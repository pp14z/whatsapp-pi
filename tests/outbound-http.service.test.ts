import { afterEach, describe, expect, it } from 'vitest';
import { OutboundHttpService } from '../src/services/outbound-http.service.js';

describe('OutboundHttpService', () => {
    let service: OutboundHttpService | undefined;

    afterEach(async () => {
        await service?.stop();
        service = undefined;
    });

    it('serves health and sends authenticated messages', async () => {
        const sent: Array<{ jid: string; text: string }> = [];
        service = new OutboundHttpService(async (jid, text) => {
            sent.push({ jid, text });
            return { success: true, messageId: 'message-1', attempts: 1 };
        });
        await service.start(0, 'test-secret');
        const base = `http://127.0.0.1:${service.port}`;

        const health = await fetch(`${base}/health`);
        expect(health.status).toBe(200);
        expect(await health.json()).toEqual({ status: 'ok' });

        const unauthorized = await fetch(`${base}/send`, { method: 'POST' });
        expect(unauthorized.status).toBe(401);

        const response = await fetch(`${base}/send`, {
            method: 'POST',
            headers: {
                authorization: 'Bearer test-secret',
                'content-type': 'application/json',
            },
            body: JSON.stringify({
                jid: '50760000000@s.whatsapp.net',
                message: 'test',
                businessKey: 'business-1',
            }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            success: true,
            messageId: 'message-1',
            businessKey: 'business-1',
        });
        expect(sent).toEqual([{ jid: '50760000000@s.whatsapp.net', text: 'test' }]);
    });
});
