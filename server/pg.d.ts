declare module 'pg' {
  export interface PoolConfig {
    connectionString?: string;
    max?: number;
    ssl?: boolean | { rejectUnauthorized?: boolean };
  }
  export interface QueryResult<T = Record<string, any>> {
    rows: T[];
    rowCount: number | null;
  }
  export class Pool {
    constructor(config?: PoolConfig);
    query<T = Record<string, any>>(text: string, values?: unknown[]): Promise<QueryResult<T>>;
    on(event: string, listener: (...args: any[]) => void): this;
    end(): Promise<void>;
  }
  export interface Notification {
    channel: string;
    payload?: string;
  }
  export class Client {
    constructor(config?: PoolConfig);
    connect(): Promise<void>;
    query<T = Record<string, any>>(text: string, values?: unknown[]): Promise<QueryResult<T>>;
    on(event: 'notification', listener: (msg: Notification) => void): this;
    on(event: string, listener: (...args: any[]) => void): this;
    end(): Promise<void>;
  }
}
