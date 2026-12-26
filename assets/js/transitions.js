/* =========================================================================
   Page-to-page and language transitions.

   Loaded in <head> without defer on purpose: the browser asks for the
   transition at the first frame, before any deferred script has run.
   Everything here is an extra. Browsers without cross-document view
   transitions, and visitors who prefer reduced motion, get plain navigation.
   ========================================================================= */
(function(){
  "use strict";
  var root = document.documentElement;
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* The intro plays once per session; after that it must not even flash. */
  try{ if(sessionStorage.getItem("introShown")) root.classList.add("intro-seen"); }catch(e){}

  /* ---- Language: the page closes into the button and opens from it ----
     i18n.js stores the flag and reloads; the fresh page starts covered, and
     i18n.js adds .lang-open once the text is in. The timeout is a safety net. */
  try{
    if(sessionStorage.getItem("langWipe")){
      sessionStorage.removeItem("langWipe");
      if(!reduce){
        root.classList.add("lang-in");
        setTimeout(function(){ root.classList.remove("lang-in", "lang-open"); }, 2600);
      }
    }
  }catch(e){}

  /* ---- Project demo: the card's clip becomes the case study's clip ---- */
  if(reduce) return;
  var NAME = "case-media";
  function file(url){
    try{ return new URL(url, location.href).pathname.split("/").pop(); }catch(e){ return ""; }
  }
  function onScreen(el){
    if(!el) return null;
    var r = el.getBoundingClientRect();
    return r.width && r.bottom > 80 && r.top < window.innerHeight - 40 ? el : null;
  }
  /* The clip on this page that belongs to the page at the other end. */
  function clipFor(otherUrl){
    var own = document.querySelector(".case-figure video");
    if(own) return /^(index\.html)?$/.test(file(otherUrl)) ? onScreen(own) : null;
    var name = file(otherUrl);
    if(!/\.html$/.test(name)) return null;
    var link = document.querySelector('.pstack__card a[href*="projects/' + name + '"]');
    return link ? onScreen(link.closest(".pstack__card").querySelector(".pcard__shot")) : null;
  }
  function clear(){
    document.querySelectorAll("[data-vt]").forEach(function(el){
      el.style.viewTransitionName = ""; el.removeAttribute("data-vt");
    });
  }
  function tag(el){
    clear();
    if(!el) return;
    el.style.viewTransitionName = NAME; el.setAttribute("data-vt", "");
  }
  window.addEventListener("pageswap", function(e){
    if(!e.viewTransition) return;
    e.viewTransition.ready.catch(function(){});
    if(e.activation && e.activation.entry) tag(clipFor(e.activation.entry.url));
  });
  window.addEventListener("pagereveal", function(e){
    clear();
    if(!e.viewTransition) return;
    var from = window.navigation && navigation.activation && navigation.activation.from;
    var el = from && from.url ? clipFor(from.url) : null;
    if(el){ root.classList.add("vt-media"); tag(el); }
    e.viewTransition.finished.then(clear, clear);
    /* Skipped transitions (a resize, a second click) reject; that is not an error. */
    e.viewTransition.ready.catch(function(){});
  });
})();
