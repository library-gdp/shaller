export const uuid = { type: 'string', pattern: '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' };

export const errors: Record<number, string> = {
  401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict',
  413: 'too_large', 422: 'invalid', 429: 'rate_limited', 500: 'internal',
};

export type Page<T> = { items: T[]; next: number | null };
export type ApiError = { error: string };
