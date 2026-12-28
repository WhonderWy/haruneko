import { Temporal } from 'temporal-polyfill';

export type UpdateSchedule = {
    frequency: 'daily' | 'weekly' | 'monthly';
    weekday: number; // ISO Monday = 1
    date: number; // 0 = last day
    time: string;
    zone: string;
};

export const defaultSchedule: UpdateSchedule = {
    frequency: 'daily', weekday: 1, date: 1, time: '00:00', zone: 'Asia/Tokyo'
};

export function validSchedule(value?: UpdateSchedule) {
    return value === undefined || !!value && ['daily', 'weekly', 'monthly'].includes(value.frequency)
        && Number.isInteger(value.weekday) && value.weekday >= 1 && value.weekday <= 7
        && Number.isInteger(value.date) && value.date >= 0 && value.date <= 31
        && typeof value.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)
        && (value.zone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(value.zone));
}

function local(time: number, zone: string) {
    return Temporal.Instant.fromEpochMilliseconds(time).toZonedDateTimeISO(zone);
}

// Only a release later on the request's local calendar day can delay a scan.
export function updateTime(schedule: UpdateSchedule, now: number, todayOnly = true) {
    const { frequency, weekday, date, time, zone } = schedule;
    if (todayOnly && time === '00:00') return;
    const [hour, minute] = time.split(':').map(Number);
    let day = local(now, zone).toPlainDate();
    for (let i = 0; i <= 62; i++, day = day.add({ days: 1 })) {
        if (frequency === 'weekly' && day.dayOfWeek !== weekday
            || frequency === 'monthly' && day.day !== (date || day.daysInMonth)) {
            if (todayOnly) return;
            continue;
        }
        const release = Temporal.ZonedDateTime.from({
            timeZone: zone, year: day.year, month: day.month, day: day.day, hour, minute
        }, { disambiguation: 'compatible' });
        if (release.epochMilliseconds > now) return release.epochMilliseconds;
        if (todayOnly) return;
    }
}

export function suggestSchedule(times: number[], zone: string) {
    const days = Map.groupBy(times.map(time => local(time, zone)), value => value.toPlainDate().toString());
    const samples = [...days.values()].filter(group => group.length === 1).map(group => group[0])
        .sort((a, b) => b.epochMilliseconds - a.epochMilliseconds).slice(0, 12);
    if (samples.length < 4) return;
    const [latest, ...older] = samples;
    const gaps = older.map((day, i) => day.toPlainDate().until(samples[i].toPlainDate()).days);
    const minutes = samples.map(day => day.hour * 60 + day.minute).sort((a, b) => a - b);
    const median = minutes[Math.floor(minutes.length / 2)];
    const time = Temporal.PlainTime.from({ hour: Math.floor(median / 60), minute: median % 60 }).toString({ smallestUnit: 'minute' });
    for (const frequency of ['daily', 'weekly', 'monthly'] as const) {
        const matches = gaps.filter((gap, i) => {
            const day = older[i];
            if (Math.abs(day.hour * 60 + day.minute - median) > 60) return false;
            if (frequency === 'monthly') return gap >= 28 && gap <= 31 && day.day === latest.day;
            return frequency === 'daily' ? gap === 1 : gap === 7 && day.dayOfWeek === latest.dayOfWeek;
        }).length;
        if (matches / gaps.length >= .75) {
            return { schedule: { zone, time, frequency, weekday: latest.dayOfWeek, date: latest.day },
                confidence: Math.round(matches * 100 / gaps.length), samples: samples.length };
        }
    }
}
