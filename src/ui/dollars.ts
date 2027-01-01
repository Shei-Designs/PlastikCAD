import { locale, tr } from '../i18n';

/** What something cost, as it is shown: about so much, to the cent, or less than one. */
export function dollars(amount: number): string {
  const written = (n: number): string => n.toLocaleString(locale, { style: 'currency', currency: 'USD' });
  return amount > 0 && amount < 0.01 ? tr('less than {amount}', { amount: written(0.01) }) : tr('about {amount}', { amount: written(amount) });
}
