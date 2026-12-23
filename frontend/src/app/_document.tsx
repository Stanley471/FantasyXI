import { Html, Head, Main, NextScript } from "next/document";
import { headers } from "next/headers";

export default async function Document() {
  // Read the CSP nonce from the header set by middleware
  const headersList = await headers();
  const nonce = headersList.get("x-csp-nonce") || "";

  return (
    <Html>
      <Head>
        {/* The nonce is applied to inline styles/scripts by Next.js automatically
            when the nonce is present in the CSP header. We also set it explicitly
            on the NextScript component for the hydration script. */}
      </Head>
      <body>
        <Main />
        <NextScript nonce={nonce} />
      </body>
    </Html>
  );
}

// Export a config to ensure this document is statically generated (optional)
export const config = {
  // This document is used for all routes
  runtime: "nodejs",
};