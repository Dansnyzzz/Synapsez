// The database backend (owner, 2026-11-20): a file's bytes stay in its row's `data` column, as they
// did before object storage, for local runs, the test suite, PGlite and self-hosters. The store
// reads and writes that column itself, so nothing here moves bytes. A call that lands here is a
// caller that did not ask blobBackend() first, and it is refused rather than half-done.

const notHere = () => new Error('File bytes are kept in the database on this deployment, not in object storage.');

export async function putBlob() {
  throw notHere();
}

export async function getBlob() {
  throw notHere();
}

export async function headBlob() {
  throw notHere();
}

export async function removeBlobs() {
  throw notHere();
}

// The routes serve the bytes themselves on this backend, as they always have.
export async function signPut() {
  throw new Error('Signed links need object storage.');
}

export async function signGet() {
  throw new Error('Signed links need object storage.');
}
