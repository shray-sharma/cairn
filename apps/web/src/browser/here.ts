import type { Auth } from "../api.ts";

/** The server these pages are from. The sign-in is in a cookie, which goes along by itself. */
export const HERE: Auth = {
  get server_url() {
    return location.origin;
  },
  token: "",
};
