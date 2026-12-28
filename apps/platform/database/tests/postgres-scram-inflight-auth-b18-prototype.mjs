import net from "node:net";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const required = ["PGHOST","PGUSER","PGPASSWORD","PGDATABASE","B18_OPERATOR_USER","B18_OPERATOR_PASSWORD","B18_TARGET_ROLE","B18_TARGET_PASSWORD","B18_INTENT_ID"];
for (const key of required) if (!process.env[key]) throw new Error(`Missing ${key}`);

const host = process.env.PGHOST;
const port = Number(process.env.PGPORT || 5432);
const database = process.env.PGDATABASE;
const targetRole = process.env.B18_TARGET_ROLE;
const targetPassword = process.env.B18_TARGET_PASSWORD;
const operator = process.env.B18_OPERATOR_USER;
const operatorPassword = process.env.B18_OPERATOR_PASSWORD;
const intentId = process.env.B18_INTENT_ID;
const applicationName = "b18_inflight_scram_probe";

const socket = net.createConnection({ host, port });
let buffer = Buffer.alloc(0);
const waiters = [];
let closedError = null;

function pump() {
  while (waiters.length && buffer.length >= 5) {
    const length = buffer.readInt32BE(1);
    if (length < 4) {
      const error = new Error("Invalid PostgreSQL backend message length");
      waiters.shift().reject(error);
      continue;
    }
    const total = 1 + length;
    if (buffer.length < total) return;
    const message = buffer.subarray(0, total);
    buffer = buffer.subarray(total);
    waiters.shift().resolve(message);
  }
}

function readMessage(timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (closedError) return reject(closedError);
    const waiter = { resolve, reject, timer: null };
    waiter.timer = setTimeout(() => {
      const index = waiters.indexOf(waiter);
      if (index >= 0) waiters.splice(index, 1);
      reject(new Error("Timed out waiting for PostgreSQL protocol message"));
    }, timeoutMs);
    const wrappedResolve = waiter.resolve;
    const wrappedReject = waiter.reject;
    waiter.resolve = value => { clearTimeout(waiter.timer); wrappedResolve(value); };
    waiter.reject = error => { clearTimeout(waiter.timer); wrappedReject(error); };
    waiters.push(waiter);
    pump();
  });
}

socket.on("data", chunk => { buffer = Buffer.concat([buffer, chunk]); pump(); });
socket.on("error", error => {
  closedError = error;
  while (waiters.length) waiters.shift().reject(error);
});
socket.on("close", () => {
  if (!closedError) closedError = new Error("PostgreSQL socket closed");
  while (waiters.length) waiters.shift().reject(closedError);
});
socket.setTimeout(15000, () => socket.destroy(new Error("PostgreSQL authentication socket timed out")));

function sendMessage(type, payload) {
  const header = Buffer.alloc(5);
  header[0] = type.charCodeAt(0);
  header.writeInt32BE(payload.length + 4, 1);
  socket.write(Buffer.concat([header, payload]));
}

function parseError(message) {
  const fields = {};
  let offset = 5;
  while (offset < message.length && message[offset] !== 0) {
    const code = String.fromCharCode(message[offset++]);
    const end = message.indexOf(0, offset);
    if (end < 0) break;
    fields[code] = message.subarray(offset, end).toString("utf8");
    offset = end + 1;
  }
  return fields.M || fields.C || "PostgreSQL authentication error";
}

function messageType(message) { return String.fromCharCode(message[0]); }

function authCode(message) {
  if (messageType(message) !== "R" || message.length < 9) return null;
  return message.readInt32BE(5);
}

function cstring(value) {
  return Buffer.concat([Buffer.from(value, "utf8"), Buffer.from([0])]);
}

function hmac(key, value) {
  return crypto.createHmac("sha256", key).update(value).digest();
}

function xor(left, right) {
  const out = Buffer.alloc(left.length);
  for (let i = 0; i < left.length; i++) out[i] = left[i] ^ right[i];
  return out;
}

function saslEscape(value) {
  return value.replace(/=/g, "=3D").replace(/,/g, "=2C");
}

function runPsql(user, password, sql) {
  const result = spawnSync("psql", ["-X","-v","ON_ERROR_STOP=1","-A","-t","-h",host,"-p",String(port),"-U",user,"-d",database,"-c",sql], {
    encoding: "utf8",
    env: { ...process.env, PGPASSWORD: password, PGSSLMODE: "disable" },
  });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || "psql command failed").trim());
  return result.stdout.trim();
}

async function main() {
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });

  const startupParams = Buffer.from(
    `user\0${targetRole}\0database\0${database}\0client_encoding\0UTF8\0application_name\0${applicationName}\0\0`,
    "utf8",
  );
  const startup = Buffer.alloc(8 + startupParams.length);
  startup.writeInt32BE(startup.length, 0);
  startup.writeInt32BE(196608, 4);
  startupParams.copy(startup, 8);
  socket.write(startup);

  const saslRequest = await readMessage();
  if (messageType(saslRequest) === "E") throw new Error(parseError(saslRequest));
  if (authCode(saslRequest) !== 10) throw new Error(`Server did not request SCRAM-SHA-256 authentication (messageType=${messageType(saslRequest)}, authCode=${authCode(saslRequest)}, response=${saslRequest.toString("hex")})`);
  const mechanisms = saslRequest.subarray(9).toString("utf8");
  if (!mechanisms.includes("SCRAM-SHA-256\0")) throw new Error("SCRAM-SHA-256 mechanism unavailable");

  const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
  const clientFirstBare = `n=${saslEscape(targetRole)},r=${nonce}`;
  const clientFirst = `n,,${clientFirstBare}`;
  const initial = Buffer.from(clientFirst, "utf8");
  const mechanism = cstring("SCRAM-SHA-256");
  const initialLength = Buffer.alloc(4);
  initialLength.writeInt32BE(initial.length, 0);
  sendMessage("p", Buffer.concat([mechanism, initialLength, initial]));

  const continueMessage = await readMessage();
  if (continueMessage[0] === "E") throw new Error(parseError(continueMessage));
  if (authCode(continueMessage) !== 11) throw new Error("Server did not send SCRAM-SHA-256 continuation");
  const serverFirst = continueMessage.subarray(9).toString("utf8");
  const attrs = Object.fromEntries(serverFirst.split(",").map(part => [part.slice(0,1), part.slice(2)]));
  if (!attrs.r || !attrs.r.startsWith(nonce) || !attrs.s || !attrs.i) throw new Error("Malformed SCRAM server-first message");

  // Pause after the server has accepted the startup identity and issued its
  // SCRAM challenge, but before the client sends proof of password possession.
  const fenceReceipt = runPsql(operator, operatorPassword,
    `SELECT * FROM b18.fence_runtime_principal('${intentId}')`);
  if (!fenceReceipt.includes(targetRole) || !fenceReceipt.endsWith("|t")) {
    throw new Error(`Unexpected mid-handshake fence receipt: ${fenceReceipt}`);
  }

  const salt = Buffer.from(attrs.s, "base64");
  const iterations = Number(attrs.i);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000000) throw new Error("Invalid SCRAM iteration count");
  const saltedPassword = crypto.pbkdf2Sync(targetPassword, salt, iterations, 32, "sha256");
  const clientFinalWithoutProof = `c=biws,r=${attrs.r}`;
  const authMessage = `${clientFirstBare},${serverFirst},${clientFinalWithoutProof}`;
  const clientKey = hmac(saltedPassword, "Client Key");
  const storedKey = crypto.createHash("sha256").update(clientKey).digest();
  const clientSignature = hmac(storedKey, authMessage);
  const proof = xor(clientKey, clientSignature).toString("base64");
  const serverKey = hmac(saltedPassword, "Server Key");
  const expectedServerSignature = hmac(serverKey, authMessage).toString("base64");
  sendMessage("p", Buffer.from(`${clientFinalWithoutProof},p=${proof}`, "utf8"));

  let authenticationOk = false;
  let readyForQuery = false;
  let serverFinalSeen = false;
  let authenticationError = "";
  for (;;) {
    let message;
    try { message = await readMessage(10000); }
    catch (error) { authenticationError = error.message; break; }
    if (messageType(message) === "E") {
      authenticationError = parseError(message);
      break;
    }
    if (messageType(message) === "R") {
      const code = authCode(message);
      if (code === 12) {
        const finalMessage = message.subarray(9).toString("utf8");
        const serverAttrs = Object.fromEntries(finalMessage.split(",").map(part => [part.slice(0,1), part.slice(2)]));
        if (serverAttrs.v && serverAttrs.v !== expectedServerSignature) throw new Error("SCRAM server signature mismatch");
        if (serverAttrs.e) throw new Error(`SCRAM server-final error: ${serverAttrs.e}`);
        serverFinalSeen = true;
      } else if (code === 0) {
        authenticationOk = true;
      }
    }
    if (messageType(message) === "Z") { readyForQuery = true; break; }
  }

  const activeCount = Number(runPsql(process.env.PGUSER, process.env.PGPASSWORD,
    `SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE usename='${targetRole}' AND backend_type='client backend'`));
  const loginEnabled = runPsql(process.env.PGUSER, process.env.PGPASSWORD,
    `SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname='${targetRole}'`);

  if (authenticationOk && serverFinalSeen && readyForQuery && activeCount > 0 && loginEnabled === "f") {
    console.log("B18 AUTH RACE OBSERVED: SCRAM authentication began before the NOLOGIN fence and completed afterwards; an ingress/authentication barrier is required.");
  } else if (authenticationOk && serverFinalSeen && !readyForQuery && activeCount === 0 && loginEnabled === "f" && /not permitted to log in|cannot log in/i.test(authenticationError)) {
    console.log("B18 AUTH RACE NOT OBSERVED: SCRAM proof reached AuthenticationOk, but PostgreSQL rejected session startup after the NOLOGIN fence and before ReadyForQuery; no target backend was established. This does not replace the independent ingress barrier or prove all connection paths.");
  } else {
    throw new Error(`Unexpected paused-authentication result: authenticationOk=${authenticationOk}, readyForQuery=${readyForQuery}, serverFinal=${serverFinalSeen}, active=${activeCount}, rolcanlogin=${loginEnabled}, error=${authenticationError}`);
  }

  if (authenticated) {
    const terminate = Buffer.alloc(4);
    terminate.writeInt32BE(4, 0);
    socket.write(Buffer.concat([Buffer.from("X"), terminate]));
  }
}

try {
  await main();
} finally {
  socket.destroy();
}
