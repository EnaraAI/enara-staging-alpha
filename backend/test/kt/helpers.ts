import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

// A throwaway database for the knowledge-tracing tests: KT_TEST_MONGODB_URI (the CI Mongo service) or an in-memory server.
let mongo: MongoMemoryServer | null = null;

export async function startDb(name: string) {
  const base = process.env.KT_TEST_MONGODB_URI;
  let uri: string;
  if (base) uri = `${base.replace(/\/+$/, '')}/kt_${name}_${Date.now()}`;
  else {
    mongo = await MongoMemoryServer.create();
    uri = mongo.getUri(`kt_${name}`);
  }
  await mongoose.connect(uri);
  return uri;
}

export async function stopDb() {
  await mongoose.connection.dropDatabase().catch(() => undefined);
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  mongo = null;
}
