import { Injectable } from '@nestjs/common';
import type { MessageEvent } from '@nestjs/common';
import { Observable, type Subscriber } from 'rxjs';

@Injectable()
export class VisitsRealtimeService {
  private readonly subscribers = new Map<
    string,
    Set<Subscriber<MessageEvent>>
  >();

  subscribe(userId: string): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let userSubscribers = this.subscribers.get(userId);
      if (!userSubscribers) {
        userSubscribers = new Set();
        this.subscribers.set(userId, userSubscribers);
      }
      userSubscribers.add(subscriber);

      return () => {
        userSubscribers?.delete(subscriber);
        if (userSubscribers?.size === 0) this.subscribers.delete(userId);
      };
    });
  }

  publish(userIds: readonly string[]): void {
    const event: MessageEvent = { type: 'visits.changed', data: {} };
    for (const userId of new Set(userIds)) {
      this.subscribers
        .get(userId)
        ?.forEach((subscriber) => subscriber.next(event));
    }
  }
}
