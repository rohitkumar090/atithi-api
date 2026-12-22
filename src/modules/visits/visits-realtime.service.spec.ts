import { describe, expect, it } from 'vitest';
import { VisitsRealtimeService } from './visits-realtime.service.js';

describe('VisitsRealtimeService', () => {
  it('only sends visit change events to subscribed users', () => {
    const realtime = new VisitsRealtimeService();
    const creatorEvents: string[] = [];
    const otherEvents: string[] = [];
    const creatorSubscription = realtime
      .subscribe('creator')
      .subscribe((event) => creatorEvents.push(event.type ?? ''));
    realtime
      .subscribe('other')
      .subscribe((event) => otherEvents.push(event.type ?? ''));

    realtime.publish(['creator']);

    expect(creatorEvents).toEqual(['visits.changed']);
    expect(otherEvents).toEqual([]);
    creatorSubscription.unsubscribe();
  });

  it('stops sending events after a client disconnects', () => {
    const realtime = new VisitsRealtimeService();
    const events: string[] = [];
    const subscription = realtime
      .subscribe('creator')
      .subscribe((event) => events.push(event.type ?? ''));

    subscription.unsubscribe();
    realtime.publish(['creator']);

    expect(events).toEqual([]);
  });
});
