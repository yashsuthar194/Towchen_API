import { Injectable, Logger } from '@nestjs/common';
import {
  IPushNotificationService,
  PushNotificationPayload,
  PushSendResult,
} from '../interfaces/push.interface';

const FCM_TIMEOUT_MS = 5000;

/**
 * FCM HTTP v1 provider using native fetch (zero extra npm dependencies).
 * Dormant when FCM_PROJECT_ID or FCM_ACCESS_TOKEN is unset — returns
 * `{ sent: false, reason: 'push_not_configured' }` without throwing.
 *
 * Topic naming used by LiveTracking:
 *   - order_{TARGET_TYPE}_{TARGET_ID}  (e.g. order_ORDER_101)
 *   - driver_{DRIVER_ID}
 *
 * For production long-running token refresh, supply a rotated OAuth2 access token
 * (or swap this provider for firebase-admin via PUSH_PROVIDER in PushModule).
 */
@Injectable()
export class FcmHttpV1Service implements IPushNotificationService {
  private readonly logger = new Logger(FcmHttpV1Service.name);

  isConfigured(): boolean {
    return Boolean(
      process.env.FCM_PROJECT_ID?.trim() &&
        process.env.FCM_ACCESS_TOKEN?.trim(),
    );
  }

  async sendToTopicAsync(
    topic: string,
    payload: PushNotificationPayload,
  ): Promise<PushSendResult> {
    return this.sendMessageAsync({ topic }, payload);
  }

  async sendToTokenAsync(
    token: string,
    payload: PushNotificationPayload,
  ): Promise<PushSendResult> {
    return this.sendMessageAsync({ token }, payload);
  }

  private async sendMessageAsync(
    target: { topic?: string; token?: string },
    payload: PushNotificationPayload,
  ): Promise<PushSendResult> {
    const projectId = process.env.FCM_PROJECT_ID?.trim();
    const accessToken = process.env.FCM_ACCESS_TOKEN?.trim();

    if (!projectId || !accessToken) {
      return { sent: false, reason: 'push_not_configured' };
    }

    try {
      const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(
        projectId,
      )}/messages:send`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          message: {
            ...target,
            notification: {
              title: payload.title,
              body: payload.body,
            },
            data: payload.data ?? {},
            android: { priority: 'HIGH' },
            apns: { headers: { 'apns-priority': '10' } },
          },
        }),
        signal: AbortSignal.timeout(FCM_TIMEOUT_MS),
      });

      const body: any = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = body?.error?.message || `HTTP ${res.status}`;
        this.logger.warn(`FCM push failed: ${msg}`);
        return { sent: false, reason: msg };
      }

      return { sent: true, messageId: body?.name };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`FCM push error: ${msg}`);
      return { sent: false, reason: msg };
    }
  }
}
