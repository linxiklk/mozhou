export class AppError extends Error {
  constructor(message, { status = 502, code = 'UPSTREAM_ERROR', extra = {} } = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function errorPayload(err) {
  if (err instanceof AppError) {
    return {
      status: err.status,
      body: { error: true, code: err.code, message: err.message, ...err.extra },
    };
  }
  return {
    status: 500,
    body: {
      error: true,
      code: 'INTERNAL_ERROR',
      message: '服务开小差了，请稍后再试。',
    },
  };
}
