// Offer the sign-up link only once a real one is set on <body data-waitlist="...">.
const url = document.body.dataset.waitlist;
if (url && /^https:\/\//.test(url)) {
  const a = document.getElementById("waitlist");
  a.href = url;
  a.hidden = false;
  document.getElementById("get-text").textContent = "The first version is being finished. Leave your email and we'll tell you once, when it's ready.";
}
