import type { SwiperContainer } from "swiper/element";

/** Keep the native scrollbar gutter while the sidebar slides move. */
export function observeSidebarMotion(container: SwiperContainer): () => void {
  const swiper = container.swiper;
  const wrapper = swiper.wrapperEl;
  // Both sidebars retain their first slide. Its attributes are outside Swiper's observer.
  const firstSlide = swiper.slides[0];
  let dragging = false;
  let disposed = false;

  const update = () => {
    if (disposed) return;
    const sliding = dragging || wrapper.getAnimations().some(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === "transform");
    firstSlide.toggleAttribute("data-sliding", sliding);
  };
  const drag = () => {
    dragging = true;
    update();
  };
  const release = () => {
    if (!dragging) return;
    dragging = false;
    // Swiper emits touchEnd before deciding whether to animate to a snap point.
    queueMicrotask(update);
  };
  const settle = (event: TransitionEvent) => {
    if (event.target === wrapper && event.propertyName === "transform") update();
  };

  swiper.on("beforeTransitionStart", update);
  swiper.on("sliderFirstMove", drag);
  swiper.on("touchEnd", release);
  wrapper.addEventListener("transitionend", settle);
  wrapper.addEventListener("transitioncancel", settle);
  return () => {
    disposed = true;
    swiper.off("beforeTransitionStart", update);
    swiper.off("sliderFirstMove", drag);
    swiper.off("touchEnd", release);
    wrapper.removeEventListener("transitionend", settle);
    wrapper.removeEventListener("transitioncancel", settle);
    firstSlide.removeAttribute("data-sliding");
  };
}
