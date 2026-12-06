import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const isHttpException = exception instanceof HttpException;
    const status = isHttpException
      ? exception.getStatus()
      : HttpStatus.INTERNAL_SERVER_ERROR;

    const exceptionResponse = isHttpException ? exception.getResponse() : null;

    let clientMessage: string | string[] = 'Internal server error';
    let internalLogMessage: string | string[] = 'Internal server error';
    let error = 'Internal Server Error';

    if (typeof exceptionResponse === 'string') {
      clientMessage = exceptionResponse;
      internalLogMessage = exceptionResponse;
    } else if (
      typeof exceptionResponse === 'object' &&
      exceptionResponse !== null
    ) {
      const respObj = exceptionResponse as Record<string, unknown>;
      clientMessage =
        (respObj['message'] as string | string[]) || clientMessage;
      internalLogMessage = clientMessage;
      error = (respObj['error'] as string) || error;
    } else if (exception instanceof Error) {
      // Nunca expor exception.message bruto (SQL, hosts internos, stack) em erros 500 não-HttpException
      internalLogMessage = exception.message;
    }

    const origin =
      (request.headers?.['origin'] as string) ||
      (request.headers?.['referer'] as string) ||
      'no-origin';

    const logPayload = `[${request.method}] ${request.url} -> Status: ${status} | Error: "${error}" | Message: ${JSON.stringify(
      internalLogMessage,
    )} [Origin: ${origin}]`;

    if (status >= 500) {
      this.logger.error(
        logPayload,
        exception instanceof Error ? exception.stack : undefined,
      );
    } else {
      this.logger.warn(logPayload);
    }

    response.status(status).json({
      statusCode: status,
      message:
        status >= 500 && !isHttpException
          ? 'Internal server error'
          : clientMessage,
      error,
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }
}
