import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  IPushNotificationService,
  PUSH_PROVIDER,
  PushNotificationPayload,
  PushSendResult,
} from './interfaces/push.interface';

/**
 * Facade for push notifications. Always fault-isolated so push errors never
 * disrupt order or tracking workflows.
 */
@Injectable()
export class PushNotificationService implements IPushNotificationService {
  private readonly logger = new Logger(PushNotificationService.name);

  constructor(
    @Inject(PUSH_PROVIDER)
    private readonly provider: IPushNotificationService,
  ) {}

  isConfigured(): boolean {
    return this.provider.isConfigured();
  }

  async sendToTopicAsync(
    topic: string,
    payload: PushNotificationPayload,
  ): Promise<PushSendResult> {
    try {
      return await this.provider.sendToTopicAsync(topic, payload);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`sendToTopicAsync(${topic}) failed: ${reason}`);
      return { sent: false, reason };
    }
  }

  async sendToTokenAsync(
    token: string,
    payload: PushNotificationPayload,
  ): Promise<PushSendResult> {
    try {
      return await this.provider.sendToTokenAsync(token, payload);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`sendToTokenAsync failed: ${reason}`);
      return { sent: false, reason };
    }
  }
}
