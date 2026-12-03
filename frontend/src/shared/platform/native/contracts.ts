export type NativeHttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface NativeApiRequest {
  readonly path: string;
  readonly method: NativeHttpMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
}

export interface NativeApiResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
}

export interface NativeApiBridge {
  send(request: NativeApiRequest, signal?: AbortSignal): Promise<NativeApiResponse>;
}
