import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { CreateServer } from 'websocket-rpc/server';
import type { Contract } from './Contract';

class AccessDeniedError extends Error {
    constructor(message?: string) {
        super(message);
        this.name = AccessDeniedError.name;
    }
}

export class RPCServer {

    private readonly httpd: Server;
    private readonly websocket: ReturnType<typeof CreateServer>;
    private allowedOrigins: RegExp[] = [];
    private token?: string = undefined;
    private contract?: Contract = undefined;

    constructor(endpoint: string, contract: Contract) {
        this.contract = contract;
        this.httpd = createServer()
            .on('connect', this.DestroyConnection.bind(this))
            .on('request', this.HandleRequest.bind(this))
            .on('upgrade', this.Authorize.bind(this));
        this.websocket = CreateServer(contract, {
            server: this.httpd,
            path: endpoint
        });
    }

    private pendingUdpdateRPC?: NodeJS.Timeout | number;

    private QueuePendingUpdateRPC(callback: () => Promise<void>) {
        clearTimeout(this.pendingUdpdateRPC);
        this.pendingUdpdateRPC = setTimeout(callback.bind(this), 2500);
    }

    private Close(): Promise<void> {
        return new Promise<void>(resolve => this.httpd.close(() => resolve()));
    }

    public Stop(): void {
        this.QueuePendingUpdateRPC(this.Close.bind(this));
    }

    public async Listen(port: number, secret: string, allowedOrigins: RegExp[]) {
        this.QueuePendingUpdateRPC(async () => {
            this.token = createHash('SHA256').update(secret).digest('hex').toUpperCase();
            this.allowedOrigins = allowedOrigins;
            await this.Close();
            this.httpd.listen(port);
        });
    }

    private DestroyConnection(request: IncomingMessage) {
        request?.socket?.destroy();
    }

    private HandleRequest(request: IncomingMessage, response: ServerResponse) {
        try {
            // Allow requests with no origin (e.g., from extensions or curl)
            const origin = request.headers.origin;
            if(origin && !this.allowedOrigins.some(pattern => pattern.test(origin))) {
                throw new AccessDeniedError(`Requests with origin '${request.headers.origin}' are not allowed!`);
            }

            const authHeader = request.headers.authorization;
            if(authHeader && authHeader.startsWith('Bearer ')) {
                const providedToken = authHeader.slice(7);
                if(providedToken !== this.token) {
                    throw new AccessDeniedError('Invalid token');
                }
            } else if(this.token) {
                const url = new URL(request.url ?? '', 'http://' + request.headers.host);
                if(url.searchParams.get('token') !== this.token) {
                    throw new AccessDeniedError('Missing or invalid token');
                }
            }

            let body = '';
            request.on('data', chunk => body += chunk);
            request.on('end', async () => {
                try {
                    const message = JSON.parse(body);
                    if(message.jsonrpc !== '2.0') {
                        throw new Error('Invalid JSON-RPC version');
                    }

                    let result;
                    let error;

                    try {
                        if(message.method === 'ping') {
                            result = 'pong';
                        } else if(this.contract && message.method in this.contract) {
                            const method = (this.contract as any)[message.method];
                            result = await method.apply(this.contract, message.params || []);
                        } else {
                            error = { code: -32601, message: 'Method not found' };
                        }
                    } catch(e) {
                        error = { code: -32000, message: e instanceof Error ? e.message : String(e) };
                    }

                    const responseObj = {
                        jsonrpc: '2.0',
                        id: message.id,
                        result: result,
                        error: error
                    };

                    response.writeHead(200, { 'Content-Type': 'application/json' });
                    response.end(JSON.stringify(responseObj));
                } catch(e) {
                    response.writeHead(400, { 'Content-Type': 'application/json' });
                    response.end(JSON.stringify({
                        jsonrpc: '2.0',
                        id: null,
                        error: { code: -32700, message: 'Parse error' }
                    }));
                }
            });
        } catch(error) {
            response.writeHead(403, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32000, message: error instanceof Error ? error.message : String(error) }
            }));
        }
    }

    private Authorize(request: IncomingMessage) {
        try {
            if(!this.allowedOrigins.some(pattern => pattern.test(request.headers.origin ?? ''))) {
                throw new AccessDeniedError(`Requests with origin '${request.headers.origin}' are not allowed!`);
            }
            if(!/upgrade/i.test(request.headers.connection ?? '')) {
                throw new AccessDeniedError(`Requests with connection '${request.headers.connection}' are not allowed!`);
            }
            if(!/websocket/i.test(request.headers.upgrade ?? '')) {
                throw new AccessDeniedError(`Request with upgrade '${request.headers.upgrade}' are not allowed!`);
            }
            if(new URL(request.url ?? '', 'http://' + request.headers.host).searchParams.get('token') !== this.token) {
                throw new AccessDeniedError('Requests with missing or invalid token are not allowed!');
            }
        } catch(error) {
            this.DestroyConnection(request);
        }
    }
}
