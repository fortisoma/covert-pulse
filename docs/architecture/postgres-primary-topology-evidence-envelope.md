# PostgreSQL Primary Topology Evidence Envelope

**Status: proposed implementation contract; schema validator implemented; provider authentication and authority verification not implemented.**

## Purpose

The [primary topology and fencing contract](./moat-lifecycle-primary-topology-fencing-contract.md) requires topology authority evidence to be bound to the exact database cluster, database and connected instance, plus a fresh decision nonce. This document defines the provider-neutral normalised envelope consumed by a future provider adapter.

## Normalised envelope

Version `postgres-primary-topology/v1` contains exactly:

- decision nonce;
- cluster, database and connected instance identity;
- leader and lease identity;
- positive leadership, restore and fencing epochs;
- topology authority and independent witness identity;
- witness checkpoint identity;
- explicit-timezone issue and expiry timestamps;
- SHA-256 digests identifying the authority proof and witness proof.

The validator also requires the expected scope and nonce to be supplied independently by the calling server-side flow. It rejects unknown fields, symbols, accessors, non-enumerable properties, malformed identifiers, invalid epochs, invalid dates, stale/expired evidence, mismatched scope and nonce mismatch.

## Implemented

- `apps/platform/src/infrastructure/postgres-primary-topology-evidence.mjs`
- `apps/platform/src/infrastructure/postgres-primary-topology-evidence.test.mjs`

The module performs strict structural, scope, timestamp and freshness validation and returns a frozen normalised envelope. It does not query PostgreSQL, call a provider, authenticate a signature, verify a lease, establish quorum, prove fencing, check witness freshness, prevent nonce replay across processes, or persist accepted epochs.

## Critical trust boundary

A SHA-256 proof digest is an identifier, not proof of authenticity. The validator MUST only be called after a provider-specific adapter independently authenticates both the topology authority proof and witness checkpoint, validates their signatures/consistency semantics, and binds them to the database identity observed on the same connection. A caller or browser must never be able to construct accepted evidence and have it treated as authenticated merely because this schema validator accepts it.

No current code is authorised to use this envelope to set `an authoritative-absence capability`. The existing PostgreSQL primary-read helper remains a limited connected-server check. Provider selection, authenticated adapter, independent witness, replay-resistant nonce/epoch state, HA fencing tests, receipt lookup and lifecycle resolver integration remain blocked.

**Status:** schema validator and synthetic tests implemented; provider semantics unverified; no production authority, database, migration or customer-data path configured.
