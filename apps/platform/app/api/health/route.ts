import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json(
    { status: "ok", application: "covert-pulse-platform" },
    { headers: { "Cache-Control": "no-store" } }
  );
}
