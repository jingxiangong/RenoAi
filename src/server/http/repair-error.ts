type ErrorStatus = 400 | 401 | 404 | 408 | 409 | 413 | 429 | 502 | 503 | 504;

export class RepairApiError extends Error {
  readonly status: ErrorStatus;

  constructor(status: ErrorStatus, message: string) {
    super(message);
    this.status = status;
  }
}
