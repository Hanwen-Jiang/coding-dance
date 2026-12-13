import { privateJson } from "../../_lib/session.ts";

// Only the Go service owns cross-device memory. Without that route, never fall back to a second store.
export const onRequest = async () => privateJson({ error: "Account memory is not enabled on this deployment." }, 501);
