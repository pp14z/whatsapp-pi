import http, { type Server } from 'node:http';

interface SendResult {
    success: boolean;
    messageId?: string;
    error?: string;
    attempts: number;
}

type SendMessage = (jid: string, text: string) => Promise<SendResult>;

/** Reports the WhatsApp session state so callers can tell "bridge up" from
 * "bridge up and actually able to send". */
type GetSessionStatus = () => string;

export class OutboundHttpService {
    private server?: Server;

    constructor(
        private readonly sendMessage: SendMessage,
        private readonly getSessionStatus?: GetSessionStatus
    ) {}

    get isListening(): boolean {
        return this.server?.listening ?? false;
    }

    get port(): number | undefined {
        const address = this.server?.address();
        return address && typeof address !== 'string' ? address.port : undefined;
    }

    async start(port: number, token: string): Promise<void> {
        if (this.isListening) return;
        if (!token) throw new Error('WHATSAPP_PI_HTTP_TOKEN is required');

        this.server = http.createServer(async (request, response) => {
            try {
                if (request.method === 'GET' && request.url === '/health') {
                    this.json(response, 200, {
                        status: 'ok',
                        whatsapp: this.getSessionStatus?.() ?? 'unknown',
                    });
                    return;
                }
                if (request.method !== 'POST' || request.url !== '/send') {
                    this.json(response, 404, { error: 'not found' });
                    return;
                }
                if (request.headers.authorization !== `Bearer ${token}`) {
                    this.json(response, 401, { error: 'unauthorized' });
                    return;
                }

                const payload = await this.readJson(request);
                if (!this.isSendRequest(payload)) {
                    this.json(response, 400, { error: 'jid and message are required' });
                    return;
                }

                const result = await this.sendMessage(payload.jid, payload.message);
                this.json(response, result.success ? 200 : 502, {
                    ...result,
                    businessKey: payload.businessKey,
                });
            } catch (error) {
                this.json(response, 500, {
                    error: error instanceof Error ? error.message : String(error),
                });
            }
        });

        await new Promise<void>((resolve, reject) => {
            this.server?.once('error', reject);
            this.server?.listen(port, '127.0.0.1', () => resolve());
        });
    }

    async stop(): Promise<void> {
        if (!this.server) return;
        const server = this.server;
        this.server = undefined;
        if (!server.listening) return;
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
    }

    private async readJson(request: http.IncomingMessage): Promise<unknown> {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request) {
            const buffer = Buffer.from(chunk);
            size += buffer.length;
            if (size > 16 * 1024) throw new Error('request body too large');
            chunks.push(buffer);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }

    private isSendRequest(value: unknown): value is {
        jid: string;
        message: string;
        businessKey?: string;
    } {
        if (!value || typeof value !== 'object') return false;
        const candidate = value as Record<string, unknown>;
        return typeof candidate.jid === 'string'
            && candidate.jid.length > 5
            && typeof candidate.message === 'string'
            && candidate.message.length > 0
            && candidate.message.length <= 6000
            && (candidate.businessKey === undefined || typeof candidate.businessKey === 'string');
    }

    private json(response: http.ServerResponse, status: number, body: unknown): void {
        const encoded = JSON.stringify(body);
        response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(encoded),
        });
        response.end(encoded);
    }
}
