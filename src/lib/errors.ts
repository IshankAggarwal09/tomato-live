export interface ErrorDetail {
  field?: string;
  message: string;
}

export class AppError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details: ErrorDetail[];
  public readonly isOperational: boolean;

  constructor(options: {
    code: string;
    message: string;
    statusCode: number;
    details?: ErrorDetail[];
    isOperational?: boolean;
  }) {
    super(options.message);
    this.name = new.target.name;
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.details = options.details ?? [];
    this.isOperational = options.isOperational ?? true;
    Error.captureStackTrace(this, new.target);
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request.', details: ErrorDetail[] = []) {
    super({ code: 'BAD_REQUEST', message, statusCode: 400, details });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'The requested resource was not found.') {
    super({ code: 'RESOURCE_NOT_FOUND', message, statusCode: 404 });
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = 'Request payload exceeds the allowed size limit.') {
    super({ code: 'PAYLOAD_TOO_LARGE', message, statusCode: 413 });
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed.', details: ErrorDetail[] = []) {
    super({ code: 'VALIDATION_ERROR', message, statusCode: 422, details });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required.') {
    super({ code: 'UNAUTHORIZED', message, statusCode: 401 });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to access this resource.') {
    super({ code: 'FORBIDDEN', message, statusCode: 403 });
  }
}

export class ConflictError extends AppError {
  constructor(code = 'CONFLICT', message = 'Resource state conflict.') {
    super({ code, message, statusCode: 409 });
  }
}
