'use strict'

/**
 * Set a form control from a compatibility smoke.
 *
 * Native selects keep the prototype-setter path, so older assertions stay
 * honest. The app's Select is a combobox input whose option list is portaled;
 * it is opened, answered by clicking the option row, and verified through the
 * input's `data-value`.
 */
async function setSelectValue(cdp, waitFor, selector, value) {
  const kind = await cdp.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return 'missing';
    if (element instanceof HTMLSelectElement) return 'native';
    if (element.getAttribute('role') === 'combobox') return 'combobox';
    return 'input';
  })()`)
  if (kind === 'missing') throw new Error(`No element for ${selector}`)

  if (kind === 'native') {
    const applied = await cdp.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element || element.disabled) return false;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(element, ${JSON.stringify(value)});
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return element.value === ${JSON.stringify(value)};
    })()`)
    if (!applied) throw new Error(`Could not select ${value} in ${selector}`)
    return
  }

  if (kind === 'input') {
    const applied = await cdp.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return false;
      const proto = element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, ${JSON.stringify(value)});
      element.dispatchEvent(new Event('input', { bubbles: true }));
      return element.value === ${JSON.stringify(value)};
    })()`)
    if (!applied) throw new Error(`Could not set ${value} in ${selector}`)
    return
  }

  const opened = await cdp.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element || element.disabled) return false;
    element.focus();
    element.click();
    return true;
  })()`)
  if (!opened) throw new Error(`Could not open ${selector}`)

  const optionAt = `(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    const popupId = input?.getAttribute('aria-controls');
    const popup = popupId ? document.getElementById(popupId) : null;
    return popup ? popup.querySelector('[data-value=' + JSON.stringify(${JSON.stringify(value)}) + ']') : null;
  })()`
  await waitFor(`Boolean(${optionAt})`, `option ${value} in ${selector}`, 15000)
  const clicked = await cdp.evaluate(
    `(() => { const option = ${optionAt}; if (!option) return false; option.click(); return true })()`
  )
  if (!clicked) throw new Error(`Could not click option ${value} in ${selector}`)
  await waitFor(
    `document.querySelector(${JSON.stringify(selector)})?.getAttribute('data-value') === ${JSON.stringify(value)}`,
    `selection ${value} in ${selector}`,
    15000
  )
}

module.exports = { setSelectValue }
