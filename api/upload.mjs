// Vercel Function: POST /api/upload — meneruskan berkas ke IPFS (Pinata) tanpa membuka PINATA_JWT ke browser.
import { handleUpload } from "./_lib/ipfs.mjs";

export default {
  fetch(request) {
    return handleUpload(request);
  },
};
