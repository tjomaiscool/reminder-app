import { generateVapidKeys } from "@mmmike/web-push/vapid";

const keys = await generateVapidKeys();
console.log(JSON.stringify(keys, null, 2));
console.log("Store the private key as a Cloudflare secret and use the public key for VAPID_PUBLIC_KEY.");
