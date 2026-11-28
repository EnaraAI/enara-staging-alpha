import type { Schema } from 'mongoose';

// Append-only enforcement for ledgers (the GradeLedger pattern, models/GradeLedger.ts): every Mongoose update, replace or delete
// throws, saving an existing document throws, and bulkWrite accepts inserts only. The one allowed raw writer for a ledger is its
// PDPL erasure function; a test greps the source so no other file touches the raw collection.
export class AppendOnlyViolation extends Error {
  constructor(collection: string, op: string) {
    super(`${collection} is append-only: ${op} is not allowed`);
    this.name = 'AppendOnlyError';
  }
}

const BLOCKED_QUERY_OPS = ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete'] as const;

export function enforceAppendOnly(schema: Schema, collection: string) {
  for (const op of BLOCKED_QUERY_OPS) {
    schema.pre(op as 'updateOne', function block() {
      throw new AppendOnlyViolation(collection, op);
    });
  }
  schema.pre('deleteOne', { document: true, query: false }, function block() {
    throw new AppendOnlyViolation(collection, 'deleteOne');
  });
  schema.pre('save', function block() {
    if (!this.isNew) throw new AppendOnlyViolation(collection, 'save');
  });
  schema.pre('bulkWrite', function block(next: (err?: Error) => void, ops: unknown[]) {
    const bad = (ops ?? []).find((o) => !(o && typeof o === 'object' && 'insertOne' in (o as object)));
    if (bad) throw new AppendOnlyViolation(collection, 'bulkWrite');
    next();
  });
}
