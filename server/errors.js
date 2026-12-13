export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const badRequest = (message) => new HttpError(400, message);
export const notFound = (what) => new HttpError(404, `${what} not found`);
