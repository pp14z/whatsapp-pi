import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetI18n } from '../../src/i18n.ts';

const baileysMocks = vi.hoisted(() => {
    const sockets: any[] = [];

    const createSocket = () => {
        const handlers = new Map<string, (event: any) => Promise<void>>();
        const socket = {
            handlers,
            ev: {
                on: vi.fn((event: string, handler: (event: any) => Promise<void>) => {
                    handlers.set(event, handler);
                }),
                removeAllListeners: vi.fn()
            },
            end: vi.fn(),
            logout: vi.fn().mockResolvedValue(undefined)
        };
        sockets.push(socket);
        return socket;
    };

    return {
        sockets,
        makeWASocket: vi.fn(() => createSocket()),
        fetchLatestBaileysVersion: vi.fn().mockResolvedValue({ version: [2, 3000, 0] }),
        makeCacheableSignalKeyStore: vi.fn((_keys: any, _logger: any) => _keys),
        reset() {
            sockets.length = 0;
            this.makeWASocket.mockReset().mockImplementation(() => createSocket());
            this.fetchLatestBaileysVersion.mockReset().mockResolvedValue({ version: [2, 3000, 0] });
            this.makeCacheableSignalKeyStore.mockReset().mockImplementation((_keys: any, _logger: any) => _keys);
        }
    };
});

vi.mock('baileys', () => ({
    makeWASocket: baileysMocks.makeWASocket,
    fetchLatestBaileysVersion: baileysMocks.fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore: baileysMocks.makeCacheableSignalKeyStore,
    DisconnectReason: {
        loggedOut: 401,
        badSession: 500,
        connectionReplaced: 440
    }
}));

const createSessionManager = () => ({
    getAuthState: vi.fn().mockResolvedValue({
        state: { creds: {}, keys: {} },
        saveCreds: vi.fn().mockResolvedValue(undefined)
    }),
    markAuthStateAvailable: vi.fn().mockResolvedValue(undefined),
    getStatus: vi.fn().mockReturnValue('connected'),
    setStatus: vi.fn().mockResolvedValue(undefined),
    deleteAuthState: vi.fn().mockResolvedValue(undefined),
    isAllowed: vi.fn().mockReturnValue(true),
    isConversationAllowed: vi.fn().mockReturnValue(true)
});

/** WhatsApp answers the handshake with 405 when it no longer accepts the pinned WhatsApp Web version. */
const clientRejectedClose = {
    connection: 'close',
    lastDisconnect: { error: { message: 'Connection Failure', output: { statusCode: 405 } } }
};

const connectionOpen = { connection: 'open' };

const closeLatestSocket = async (event: unknown) => {
    const socket = baileysMocks.sockets.at(-1);
    await socket.handlers.get('connection.update')!(event);
};

describe('WhatsAppService client version rejection (405)', () => {
    beforeEach(() => {
        resetI18n();
        baileysMocks.reset();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('keeps retrying while below the cap', async () => {
        vi.useFakeTimers();
        const { WhatsAppService } = await import('../../src/services/whatsapp.service.ts');
        const sessionManager = createSessionManager();
        const service = new WhatsAppService(sessionManager as any);
        const statusUpdates: string[] = [];
        service.setStatusCallback(status => statusUpdates.push(status));

        await service.start();
        expect(baileysMocks.makeWASocket).toHaveBeenCalledTimes(1);

        await closeLatestSocket(clientRejectedClose);
        await vi.advanceTimersByTimeAsync(5_001);

        expect(baileysMocks.makeWASocket).toHaveBeenCalledTimes(2);
        expect(statusUpdates).not.toContain('| WhatsApp: Unsupported client version - update whatsapp-pi, then reconnect');

        await service.stop();
    });

    it('stops retrying after five consecutive rejections instead of looping forever', async () => {
        vi.useFakeTimers();
        const { WhatsAppService } = await import('../../src/services/whatsapp.service.ts');
        const sessionManager = createSessionManager();
        const service = new WhatsAppService(sessionManager as any);
        const statusUpdates: string[] = [];
        service.setStatusCallback(status => statusUpdates.push(status));

        await service.start();

        for (let attempt = 1; attempt < 5; attempt++) {
            await closeLatestSocket(clientRejectedClose);
            await vi.advanceTimersByTimeAsync(120_001);
            expect(baileysMocks.makeWASocket).toHaveBeenCalledTimes(attempt + 1);
        }

        await closeLatestSocket(clientRejectedClose);
        const socketsAfterGivingUp = baileysMocks.sockets.length;

        await vi.advanceTimersByTimeAsync(600_000);

        expect(baileysMocks.sockets.length).toBe(socketsAfterGivingUp);
        expect(sessionManager.setStatus).toHaveBeenLastCalledWith('disconnected');
        expect(statusUpdates).toContain('| WhatsApp: Unsupported client version - update whatsapp-pi, then reconnect');
    });

    it('resets the counter after a successful connection', async () => {
        vi.useFakeTimers();
        const { WhatsAppService } = await import('../../src/services/whatsapp.service.ts');
        const sessionManager = createSessionManager();
        const service = new WhatsAppService(sessionManager as any);

        await service.start();

        for (let attempt = 1; attempt < 5; attempt++) {
            await closeLatestSocket(clientRejectedClose);
            await vi.advanceTimersByTimeAsync(120_001);
        }

        await closeLatestSocket(connectionOpen);
        expect(sessionManager.setStatus).toHaveBeenLastCalledWith('connected');

        for (let attempt = 1; attempt < 5; attempt++) {
            await closeLatestSocket(clientRejectedClose);
            await vi.advanceTimersByTimeAsync(120_001);
        }

        expect(baileysMocks.makeWASocket).toHaveBeenCalledTimes(9);

        await service.stop();
    });
});
