// Vercel Function: GET /api/config — gateway IPFS yang dipakai frontend untuk membaca berkas.
import { handleConfig } from "./_lib/ipfs.mjs";

export default {
  fetch() {
    return handleConfig();
  },
};
