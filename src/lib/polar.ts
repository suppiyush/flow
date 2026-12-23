import { Polar } from "@polar-sh/sdk";

/** Billing is optional. Without a token every signed-in user can use the app. */
export const isBillingEnabled = Boolean(process.env.POLAR_ACCESS_TOKEN);

export const polarClient = new Polar({
  accessToken: process.env.POLAR_ACCESS_TOKEN,
  server: "sandbox",
});
