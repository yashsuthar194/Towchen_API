export interface PushNotificationPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

export interface PushSendResult {
  sent: boolean;
  messageId?: string;
  reason?: string;
}

export const PUSH_PROVIDER = Symbol('PUSH_PROVIDER');

/**
 * Push notification abstraction (FCM / APNs).
 * Gracefully no-ops when credentials are not configured in the environment.
 */
export interface IPushNotificationService {
  isConfigured(): boolean;
  sendToTopicAsync(
    topic: string,
    payload: PushNotificationPayload,
  ): Promise<PushSendResult>;
  sendToTokenAsync(
    token: string,
    payload: PushNotificationPayload,
  ): Promise<PushSendResult>;
}
