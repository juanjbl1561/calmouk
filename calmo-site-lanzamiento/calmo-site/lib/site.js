const officialSite = 'https://calmo.co.uk';
// Fail back to the official domain if the environment still contains an old URL.
const configuredSite = (process.env.SITE_URL || '').trim().replace(/\/$/, '');
export const SITE_URL = configuredSite === officialSite ? configuredSite : officialSite;
export const FROM = 'Calmo <orders@calmo.co.uk>';
export const REPLY_TO = 'contact@calmo.co.uk';
