document.addEventListener('DOMContentLoaded', () => {
  // If IntersectionObserver is not supported, just make everything visible immediately
  if (!window.IntersectionObserver) {
    document.querySelectorAll('.fade-up').forEach(el => el.classList.add('visible'));
    return;
  }

  // Intersection Observer for subtle fade-in animations
  const observerOptions = {
    root: null,
    rootMargin: '0px',
    threshold: 0.1
  };

  const observer = new IntersectionObserver((entries, observer) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        // Stop observing once animated
        observer.unobserve(entry.target);
      }
    });
  }, observerOptions);

  // Select all elements with fade-up class
  const fadeElements = document.querySelectorAll('.fade-up');
  
  // If user prefers reduced motion, CSS forces opacity 1, 
  // but we observe them anyway for structural consistency
  fadeElements.forEach(el => {
    observer.observe(el);
  });
});
