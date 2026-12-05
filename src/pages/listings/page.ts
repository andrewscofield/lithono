import { html, htmlRegion, streamValues, valueRegion, type Loader } from 'lithono';
import { labelFor } from '../../lib/schemas/auth.ts';
import { sqlite } from '../../server/db.ts';
import { createPropertyRepository, type Property } from '../../server/repositories/properties.ts';
import { getProviderConfig } from '../../server/integrations/config.ts';
import type { MapPoint } from '../../components/property-map/property-map.ts';

export const meta = () => ({ title: 'Listings · Lithono' });
export const hydrate = true;

export const regions = {
  listings: htmlRegion((listing: Property) => html`
    <article class="card">
      ${listing.image ? html`<img src=${listing.image} alt="Illustration, not a property photograph" width="320" height="160" loading="lazy">` : ''}
      <h2><a href=${`/listings/${listing.id}`}>${listing.address}</a></h2>
      <p>${listing.location}</p><p>${listing.description}</p>
      <dl class="card__meta">
        <div><dt>Price</dt><dd>$${listing.price.toLocaleString()}</dd></div>
        <div><dt>Type</dt><dd>${labelFor(listing.kind)}</dd></div>
        <div><dt>Status</dt><dd>${labelFor(listing.status)}</dd></div>
        ${listing.featured ? html`<div><dt>Featured</dt><dd>Yes</dd></div>` : ''}
      </dl>
    </article>`, () => html`<p role="alert">The remaining listings could not be loaded.</p>`),
  coordinates: valueRegion<MapPoint>(() => html`<p role="alert">Map coordinates could not be loaded.</p>`),
};

export function loader({ request, user }: Loader) {
  const { listings, query, total, pages } = createPropertyRepository(sqlite).search(request.url);
  return {
    explorer: { query, pages, map: getProviderConfig().map, href: request.url },
    total, page: query.page, pages,
    listings: streamValues(async function* () { yield* listings; }),
    coordinates: streamValues(async function* () {
      for (const { id, address, latitude, longitude } of listings) {
        if (latitude != null && longitude != null) yield { id, address, latitude, longitude };
      }
    }),
    user: user ? { id: user.id, email: user.email, name: user.name } : null,
  };
}
