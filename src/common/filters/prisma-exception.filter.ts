import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';

/**
 * Turns database errors into clear messages instead of "500 Internal server error":
 *   P2003 — the row is still used by other records (e.g. permanent delete of a
 *           building that still has floors) → 409 with a hint to deactivate.
 *   P2002 — duplicate value on a unique field → 409.
 *   P2025 — record not found → 404.
 */
@Catch()
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Database');

  catch(exception: any, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    if (exception instanceof HttpException) {
      response.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    const code: string | undefined = exception?.code;
    if (code === 'P2003') {
      return response.status(HttpStatus.CONFLICT).json({
        statusCode: 409,
        error: 'Conflict',
        message:
          'This record is still used by other records, so it cannot be deleted permanently. Deactivate it instead, or delete the records that use it first.',
      });
    }
    if (code === 'P2002') {
      const target = exception?.meta?.target;
      return response.status(HttpStatus.CONFLICT).json({
        statusCode: 409,
        error: 'Conflict',
        message: `A record with the same ${Array.isArray(target) ? target.join(', ') : (target ?? 'value')} already exists.`,
      });
    }
    if (code === 'P2025') {
      return response
        .status(HttpStatus.NOT_FOUND)
        .json({
          statusCode: 404,
          error: 'Not Found',
          message: 'Record not found.',
        });
    }
    // Invalid query built from user input (e.g. sorting by a field the list does not have).
    if (exception?.name === 'PrismaClientValidationError') {
      this.logger.warn(String(exception?.message ?? '').split('\n').slice(-1)[0]);
      return response.status(HttpStatus.BAD_REQUEST).json({ statusCode: 400, error: 'Bad Request', message: 'Invalid query.' });
    }
    this.logger.error(exception?.message ?? exception, exception?.stack);
    return response
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json({ statusCode: 500, message: 'Internal server error' });
  }
}
