// The write key of the agent that opens a review: random, sent with each batch of patches; the review keeps its hash.

/** A new random write key: 64 hex digits. */
export function randomKey(): string {
	return hex(crypto.getRandomValues(new Uint8Array(32)));
}

/** The SHA-256 of `text`, as hex. */
export async function sha256(text: string): Promise<string> {
	return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

function hex(bytes: Uint8Array): string {
	return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
