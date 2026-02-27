export interface GammaMarket {
    id: string;
    question: string;
    description: string;
    end_date_iso: string;
    game_start_time: string;
    clobTokenIds: string[] | string; // Can be stringified JSON
    outcomes?: string[] | string; // Can be stringified JSON
    active: boolean;
    slug: string;
    endDate?: string;
}

export interface GammaEvent {
    id: string;
    title: string;
    slug: string;
    markets: GammaMarket[];
}

const fetchEventBySlug = async (slug: string): Promise<GammaMarket | null> => {
    const attemptFetch = async (retry: boolean): Promise<GammaMarket | null> => {
        try {
            const url = `https://gamma-api.polymarket.com/events?slug=${slug}`;
            const response = await fetch(url);

            if (!response.ok) {
                console.warn(`Gamma API returned status: ${response.status} for slug ${slug}`);
                return null;
            }

            const events = await response.json() as GammaEvent[];
            if (events.length === 0) return null;

            const event = events[0];
            // The event usually contains one market for these specific slugs
            if (event.markets && event.markets.length > 0) {
                return event.markets[0];
            }
            return null;
        } catch (error) {
            if (!retry) {
                console.warn(`Error fetching slug ${slug} (Attempt 1). Retrying in 1s...`);
                await new Promise(resolve => setTimeout(resolve, 1000));
                return attemptFetch(true);
            }
            console.error(`Error fetching slug ${slug} (Final Attempt):`, error);
            return null;
        }
    };

    return attemptFetch(false);
};

export const findActiveMarket = async (): Promise<{ upTokenId: string, downTokenId: string } | null> => {
    try {


        const nowSec = Math.floor(Date.now() / 1000);
        const currentIntervalStart = Math.floor(nowSec / 300) * 300;

        // Try current interval
        const currentSlug = `btc-updown-5m-${currentIntervalStart}`;
        // console.log(`Checking slug: ${currentSlug}`);

        let targetMarket = await fetchEventBySlug(currentSlug);

        // Fallback: Try next interval if current is missing or inactive
        if (!targetMarket || !targetMarket.active) {
            const nextIntervalStart = currentIntervalStart + 300;
            const nextSlug = `btc-updown-5m-${nextIntervalStart}`;
            console.log(`Current interval market inactive/missing. Checking next slug: ${nextSlug}`);
            targetMarket = await fetchEventBySlug(nextSlug);
        }

        if (!targetMarket) {
            console.error('Could not find active market for current or next interval.');
            return null;
        }

        // console.log(`Found market: ${targetMarket.question}`);

        // Parse 'outcomes' if it's a string
        let outcomes = targetMarket.outcomes;
        if (typeof outcomes === 'string') {
            try {
                outcomes = JSON.parse(outcomes);
            } catch (e) {
                console.error('Failed to parse outcomes string:', e);
                outcomes = [];
            }
        }

        // Extract 'Up' and 'Down' token IDs
        let upIndex = 0;
        let downIndex = 1; // Default assumption
        if (outcomes && Array.isArray(outcomes)) {
            const foundUpIndex = outcomes.findIndex((o: string) =>
                o.toLowerCase() === "up" || o.toLowerCase() === "yes"
            );
            if (foundUpIndex !== -1) upIndex = foundUpIndex;

            const foundDownIndex = outcomes.findIndex((o: string) =>
                o.toLowerCase() === "down" || o.toLowerCase() === "no"
            );
            if (foundDownIndex !== -1) downIndex = foundDownIndex;
        }

        // Parse 'clobTokenIds' if it's a string
        let tokenIds = targetMarket.clobTokenIds;
        if (typeof tokenIds === 'string') {
            try {
                tokenIds = JSON.parse(tokenIds);
            } catch (e) {
                console.error('Failed to parse clobTokenIds string:', e);
                tokenIds = [];
            }
        }

        if (tokenIds && Array.isArray(tokenIds) && tokenIds.length > upIndex && tokenIds.length > downIndex) {
            return {
                upTokenId: tokenIds[upIndex],
                downTokenId: tokenIds[downIndex]
            };
        } else {
            console.error('clobTokenIds missing, empty, or invalid format.');
            return null;
        }

    } catch (error) {
        console.error('Error in market discovery:', error);
        return null;
    }
};
