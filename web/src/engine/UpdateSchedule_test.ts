import { describe, expect, it } from 'vitest';
import { defaultSchedule, suggestSchedule, updateTime, validSchedule } from './UpdateSchedule';

describe('expected release time', () => {
    it('waits only before a release on the same day in the configured zone', () => {
        const friday = { ...defaultSchedule, frequency: 'weekly' as const, weekday: 5, time: '08:00' };
        const at = Date.parse('2026-01-01T23:00Z');
        expect(updateTime(friday, at - 1)).toBe(at);
        expect(updateTime(friday, at)).toBeUndefined();
        expect(updateTime(friday, Date.parse('2025-12-30T00:00Z'))).toBeUndefined();
        expect(updateTime(defaultSchedule, at)).toBeUndefined();
    });

    it('distinguishes last day from a numbered day absent this month', () => {
        const schedule = { ...defaultSchedule, frequency: 'monthly' as const, time: '10:00', date: 0 };
        const now = Date.parse('2028-02-29T00:00Z');
        expect(updateTime(schedule, now)).toBe(now + 3600000);
        expect(updateTime({ ...schedule, date: 31 }, now)).toBeUndefined();
        expect(updateTime({ ...schedule, date: 31 }, now, false)).toBe(Date.parse('2028-03-31T01:00Z'));
    });

    it('moves skipped times forward and uses the earlier repeated hour', () => {
        const schedule = { ...defaultSchedule, zone: 'America/New_York', time: '02:30' };
        expect(updateTime(schedule, Date.parse('2026-03-08T05:00Z'))).toBe(Date.parse('2026-03-08T07:30Z'));
        expect(updateTime({ ...schedule, time: '01:30' }, Date.parse('2026-11-01T04:00Z'))).toBe(Date.parse('2026-11-01T05:30Z'));
        expect(validSchedule({ ...schedule, time: '25:00' })).toBe(false);
    });

    it('suggests stable weekly patterns and excludes batches', () => {
        const times = [2, 9, 16, 23].map(day => Date.UTC(2026, 0, day, 9));
        expect(suggestSchedule(times, 'Asia/Tokyo')).toMatchObject({
            confidence: 100, schedule: { frequency: 'weekly', weekday: 5, time: '18:00' }
        });
        expect(suggestSchedule([...times, times[0] + 60000], 'Asia/Tokyo')).toBeUndefined();
    });
});
