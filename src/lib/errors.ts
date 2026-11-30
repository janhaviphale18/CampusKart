export class AppError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(message: string, status = 400, code = "BAD_REQUEST", details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError(message, 400, "BAD_REQUEST", details);

export const unauthorized = (message = "Please log in to continue.") =>
  new AppError(message, 401, "UNAUTHORIZED");

export const forbidden = (message = "You do not have access to this.") =>
  new AppError(message, 403, "FORBIDDEN");

export const notFound = (message = "Not found.") => new AppError(message, 404, "NOT_FOUND");

export const conflict = (message: string) => new AppError(message, 409, "CONFLICT");

export const tooMany = (message = "Too many attempts. Please wait and try again.") =>
  new AppError(message, 429, "RATE_LIMITED");

export function errorResponse(error: unknown): Response {
  if (error instanceof AppError) {
    return Response.json(
      { error: error.message, code: error.code, details: error.details },
      { status: error.status }
    );
  }
  console.error("[api]", error);
  return Response.json(
    { error: "Something went wrong on the server. Please try again.", code: "INTERNAL" },
    { status: 500 }
  );
}
