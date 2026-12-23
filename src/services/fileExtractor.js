export class FileExtractError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'FileExtractError';
    this.status = status;
  }
}
