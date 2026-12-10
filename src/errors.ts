// An error a caller can act on: an HTTP-style status (400 for a bad change, 409 for a conflict), a plain
// message saying what to do, and optional details a program can read.
export class MosaicError extends Error {
  status: number;
  detail?: unknown;
  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export const bad = (message: string, detail?: unknown) => new MosaicError(400, message, detail);
