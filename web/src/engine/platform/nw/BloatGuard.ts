import type { IBloatGuard } from '../BloatGuard';

export default class implements IBloatGuard {

    constructor(private readonly patterns: Array<string>) {}

    public async Initialize(): Promise<void> {
        const RULE_ID_START = 1000001;

        const existingRules =
            await chrome.declarativeNetRequest.getDynamicRules();

        const removeRuleIds = existingRules
            .filter(rule =>
                rule.id >= RULE_ID_START &&
                rule.id < RULE_ID_START + 100000
            )
            .map(rule => rule.id);

        const addRules = this.patterns.map<chrome.declarativeNetRequest.Rule>(
            (pattern, index) => ({
                id: RULE_ID_START + index,
                condition: {
                    urlFilter: pattern,
                    resourceTypes: [
                        'main_frame',
                        'sub_frame',
                        'script',
                        'image',
                        'xmlhttprequest'
                    ]
                },
                action: {
                    type: 'redirect',
                    redirect: {
                        url: 'data:text/plain;base64,'
                    }
                }
            })
        );

        await chrome.declarativeNetRequest.updateDynamicRules({
            removeRuleIds,
            addRules
        });
    }
}
