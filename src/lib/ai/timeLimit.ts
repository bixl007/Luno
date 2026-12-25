/**
 * A signal that ends a request after `ms` in total, or when `signal` does. axios's own timeout measures only silence once
 * the response has begun, so a server that sends a byte now and then would never reach it.
 */
export const within = (ms: number, signal?: AbortSignal): AbortSignal => AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);
