(() => {
  window.paintTiaotiaoAvatar = (element) => {
    if (!element) return;
    element.style.backgroundImage = 'url("assets/avatar.webp")';
    element.style.backgroundSize = 'contain';
    element.style.backgroundPosition = 'center';
    element.style.backgroundRepeat = 'no-repeat';
  };
})();
