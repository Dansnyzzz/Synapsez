// The database backend (owner, 2026-11-20): a file's bytes stay in its row's `data` column, as they
// did before object storage, for local runs, the test suite, PGlite and self-hosters. The store
// reads and writes that column itself, so nothing here moves bytes. A call that lands here is a
// caller that did not ask blobBackend() first, and it is refused rather than half-done.
//
// Arrow functions so each is typed as never returning: index.js hands their result on, and a
// function declaration that only throws is typed as returning nothing, which would widen every
// caller's answer to "maybe nothing".

const notHere = () => new Error('File bytes are kept in the database on this deployment, not in object storage.');

export const putBlob = async () => {
  throw notHere();
};

export const getBlob = async () => {
  throw notHere();
};

export const headBlob = async () => {
  throw notHere();
};

export const removeBlobs = async () => {
  throw notHere();
};

// The routes serve the bytes themselves on this backend, as they always have.
export const signPut = async () => {
  throw new Error('Signed links need object storage.');
};

export const signGet = async () => {
  throw new Error('Signed links need object storage.');
};
