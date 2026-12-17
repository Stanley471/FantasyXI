This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Escrow yield estimator

The `/escrow/yield` route and the compact estimator embedded in league escrow
views model a fixed nominal annual rate with daily, weekly, monthly, quarterly,
yearly, or continuous compounding. Gross yield, the platform fee (hard capped
at `500` bps, or 5% of earned yield), net yield, accrued yield, and milestone
projections are calculated deterministically in
`src/lib/finance/escrowYield.ts`.

The estimator defaults can be configured through the public environment
variables in `.env.example`:

- `NEXT_PUBLIC_ESCROW_DEFAULT_PRINCIPAL`
- `NEXT_PUBLIC_ESCROW_DEFAULT_APY`
- `NEXT_PUBLIC_ESCROW_DEFAULT_TERM_DAYS`

Projections are illustrative and do not change on-chain escrow balances.

## SEP-0007 mobile signing

`web+stellar:tx` links can be inspected and signed at `/wallet/sep7`, while
the escrow payment modal generates a QR code and mobile wallet link for a
prepared deposit transaction. Requests validate the URI scheme, network
passphrase, transaction XDR, callback URL, signer binding, and time bounds.

Set `NEXT_PUBLIC_SEP7_CALLBACK_URL` to deliver the signed transaction XDR to an
application callback endpoint. When it is omitted, signed transactions are
submitted directly to the configured Soroban RPC endpoint.

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
