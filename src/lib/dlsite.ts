import { DLSITE_AFFILIATE_ID } from '../server/constants'

/**
 * A work's page on DLsite, through drdb's affiliate link. `site` is the
 * work's `site_id` (`maniax`, `home`, …).
 */
export const dlsiteLink = (productId: string, site: string | null) =>
  `https://dlaf.jp/${site ?? 'maniax'}/dlaf/=/t/n/link/work/aid/${DLSITE_AFFILIATE_ID}/id/${productId}.html`

/** DLsite's banner (200×40), shown above the text of the link to a work's page. */
export const DLSITE_BANNER = 'https://www.dlsite.com/img/male/dojin/bn_pc_200_40_dojin_01.jpg'
