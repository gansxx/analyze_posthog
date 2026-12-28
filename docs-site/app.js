document.querySelectorAll('.code-wrap').forEach((wrap) => {
  const pre = wrap.querySelector('pre')
  if (!pre) return
  const btn = document.createElement('button')
  btn.className = 'copy-btn'
  btn.type = 'button'
  btn.textContent = '复制'
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.innerText)
      btn.textContent = '已复制 ✓'
      setTimeout(() => (btn.textContent = '复制'), 1500)
    } catch {
      btn.textContent = '请手动复制'
    }
  })
  wrap.appendChild(btn)
})

const links = Array.from(document.querySelectorAll('.nav-link[href^="#"]'))
const sections = links
  .map((a) => document.querySelector(a.getAttribute('href')))
  .filter(Boolean)

function updateActive() {
  let current = sections[0]
  for (const sec of sections) {
    if (sec.getBoundingClientRect().top <= 120) current = sec
  }
  links.forEach((a) => {
    a.classList.toggle('active', current && a.getAttribute('href') === `#${current.id}`)
  })
}

window.addEventListener('scroll', updateActive, { passive: true })
updateActive()
