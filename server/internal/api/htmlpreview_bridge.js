(function () {
  'use strict';
  if (window.__icodePreviewBridgeInstalled) return;
  window.__icodePreviewBridgeInstalled = true;

  var SOURCE = 'icode-preview-bridge';
  var HOST_SOURCE = 'icode-preview-host';
  var nativeTransport = window.__icodePreviewTransport &&
    typeof window.__icodePreviewTransport.send === 'function'
    ? window.__icodePreviewTransport
    : null;
  var MAX_TEXT = 200;
  var MAX_HTML = 4096;
  var MAX_SELECTOR = 700;
  var MAX_ANCESTORS = 10;
  var MAX_NEARBY = 10;
  var MAX_MARKERS = 50;
  var pickActive = false;
  var hoverElement = null;
  var selectedElement = null;
  var savedCursor = '';
  var overlayHost = null;
  var shadow = null;
  var highlightBox = null;
  var highlightLabel = null;
  var selectionBox = null;
  var markersLayer = null;
  var flashBox = null;
  var markers = [];
  var flashElement = null;
  var flashStarted = 0;
  var flashFrame = 0;
  var selectedFrame = 0;
  var lastSelectedRect = '';
  var secretPattern = /access_token|auth_token|api[_-]?key|apikey|client_secret|oauth_state|session[_-]?id|csrf|secret|password|passwd|token/i;
  var safeAttrs = {
    id: true, class: true, name: true, type: true, role: true, href: true, src: true,
    alt: true, title: true, placeholder: true, 'for': true, action: true, method: true,
    'aria-label': true, 'aria-labelledby': true, 'aria-describedby': true, 'aria-hidden': true
  };

  function send(message) {
    var payload = Object.assign({ source: SOURCE }, message);
    if (nativeTransport) {
      try {
        nativeTransport.send(payload);
      } catch (error) {
        // The guest transport can disappear during navigation.
      }
      return;
    }
    try {
      window.parent.postMessage(payload, '*');
    } catch (error) {
      // A detached frame has no parent to answer.
    }
  }

  function cleanupText(value, limit) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, limit);
  }

  function round(value) {
    return Math.round(value * 100) / 100;
  }

  function rectPayload(rect) {
    return {
      x: round(rect.x),
      y: round(rect.y),
      width: round(Math.max(0, rect.width)),
      height: round(Math.max(0, rect.height))
    };
  }

  function clamp(value, min, max) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
  }

  function ensureOverlay() {
    if (overlayHost && overlayHost.isConnected) return;
    if (!document.documentElement) return;
    if (!overlayHost) {
      overlayHost = document.createElement('div');
      overlayHost.id = '__icode_preview_overlay__';
      overlayHost.setAttribute('aria-hidden', 'true');
      overlayHost.style.setProperty('position', 'fixed', 'important');
      overlayHost.style.setProperty('inset', '0', 'important');
      overlayHost.style.setProperty('margin', '0', 'important');
      overlayHost.style.setProperty('padding', '0', 'important');
      overlayHost.style.setProperty('border', '0', 'important');
      overlayHost.style.setProperty('pointer-events', 'none', 'important');
      overlayHost.style.setProperty('z-index', '2147483647', 'important');
      overlayHost.style.setProperty('background', 'transparent', 'important');
      shadow = overlayHost.attachShadow({ mode: 'closed' });
      var style = document.createElement('style');
      style.textContent = [
        ':host{all:initial}',
        '.icode-box{position:fixed;box-sizing:border-box;pointer-events:none;display:none;border-radius:2px}',
        '.icode-highlight{border:2px solid #2563eb;background:rgba(37,99,235,.12);z-index:2}',
        '.icode-selection{border:2px solid #f97316;background:rgba(249,115,22,.1);z-index:3}',
        '.icode-flash{border:2px solid #f97316;background:rgba(249,115,22,.16);z-index:4}',
        '.icode-label{position:fixed;box-sizing:border-box;max-width:60vw;padding:2px 6px;border-radius:4px;',
        'background:#111827;color:#fff;font:11px/1.35 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;',
        'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;display:none;z-index:5}',
        '.icode-markers{position:fixed;inset:0;pointer-events:none;z-index:6}',
        '.icode-marker{position:fixed;display:flex;align-items:center;justify-content:center;box-sizing:border-box;',
        'width:18px;height:18px;border-radius:999px;background:#111827;color:#fff;border:2px solid #fff;',
        'box-shadow:0 1px 4px rgba(0,0,0,.35);font:600 10px/1 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;',
        'transform:translate(-15%,-15%);pointer-events:none}'
      ].join('');
      shadow.appendChild(style);
      markersLayer = document.createElement('div');
      markersLayer.className = 'icode-markers';
      highlightBox = document.createElement('div');
      highlightBox.className = 'icode-box icode-highlight';
      selectionBox = document.createElement('div');
      selectionBox.className = 'icode-box icode-selection';
      flashBox = document.createElement('div');
      flashBox.className = 'icode-box icode-flash';
      highlightLabel = document.createElement('div');
      highlightLabel.className = 'icode-label';
      shadow.appendChild(markersLayer);
      shadow.appendChild(flashBox);
      shadow.appendChild(selectionBox);
      shadow.appendChild(highlightBox);
      shadow.appendChild(highlightLabel);
    }
    document.documentElement.appendChild(overlayHost);
  }

  function showBox(box, rect) {
    if (!box) return;
    box.style.display = 'block';
    box.style.left = Math.round(rect.left) + 'px';
    box.style.top = Math.round(rect.top) + 'px';
    box.style.width = Math.max(0, Math.round(rect.width)) + 'px';
    box.style.height = Math.max(0, Math.round(rect.height)) + 'px';
  }

  function hideBox(box) {
    if (box) box.style.display = 'none';
  }

  function resolveElement(event) {
    if (typeof event.composedPath === 'function') {
      var path = event.composedPath();
      for (var index = 0; index < path.length; index += 1) {
        var node = path[index];
        if (node === overlayHost) return null;
        if (node && node.nodeType === 1) return node;
      }
      return null;
    }
    var target = event.target;
    if (!target || target === overlayHost) return null;
    if (target.nodeType === 1) return target;
    return target.parentElement || null;
  }

  function describeNode(el) {
    if (!el || !el.tagName) return '';
    var text = el.tagName.toLowerCase();
    if (el.id) text += '#' + el.id;
    var classes = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [];
    if (classes.length > 0) text += '.' + classes.slice(0, 2).join('.');
    return cleanupText(text, 120);
  }

  function labelFor(el) {
    var tag = el.tagName.toLowerCase();
    var name = getAccessibleName(el) || textFor(el);
    return name ? tag + ' "' + cleanupText(name, 50) + '"' : tag;
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, function (char) { return '\\' + char; });
  }

  function uniqueIdSelector(el) {
    if (!el.id) return '';
    var selector = '#' + cssEscape(el.id);
    try {
      return document.querySelectorAll(selector).length === 1 ? selector : '';
    } catch (error) {
      return '';
    }
  }

  function buildSelector(el) {
    if (el === document.documentElement) return 'html';
    if (el === document.body) return 'body';
    var idSelector = uniqueIdSelector(el);
    if (idSelector) return idSelector.slice(0, MAX_SELECTOR);
    var parts = [];
    var current = el;
    var depth = 0;
    while (current && current.nodeType === 1 && current !== document.documentElement && depth < 12) {
      var localId = uniqueIdSelector(current);
      if (localId) {
        parts.unshift(localId);
        break;
      }
      var tag = current.tagName.toLowerCase();
      var part = tag;
      var parent = current.parentElement;
      if (parent) {
        var sameTag = [];
        for (var index = 0; index < parent.children.length; index += 1) {
          if (parent.children[index].tagName === current.tagName) sameTag.push(parent.children[index]);
        }
        if (sameTag.length > 1) part += ':nth-of-type(' + (sameTag.indexOf(current) + 1) + ')';
      }
      parts.unshift(part);
      if (current === document.body) break;
      current = parent;
      depth += 1;
    }
    if (parts.length === 0) return el.tagName.toLowerCase();
    var selector = parts.join(' > ');
    try {
      if (document.querySelectorAll(selector).length !== 1 && parts[0] !== 'body') {
        selector = 'body > ' + selector;
      }
    } catch (error) {
      selector = parts.join(' > ');
    }
    return selector.slice(0, MAX_SELECTOR);
  }

  function getAccessibleName(el) {
    var direct = el.getAttribute('aria-label');
    if (direct) return cleanupText(direct, 120);
    var labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      var names = labelledBy.trim().split(/\s+/).slice(0, 3).map(function (id) {
        var node = document.getElementById(id);
        return node ? (node.innerText || node.textContent || '') : '';
      }).join(' ');
      if (names.trim()) return cleanupText(names, 120);
    }
    var alt = el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder');
    if (alt) return cleanupText(alt, 120);
    return '';
  }

  function textFor(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      return cleanupText(el.getAttribute('placeholder') || '', MAX_TEXT);
    }
    if (tag === 'select') {
      var option = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
      return cleanupText(option ? option.textContent : '', MAX_TEXT);
    }
    var text = typeof el.innerText === 'string' ? el.innerText : el.textContent;
    return cleanupText(text || '', MAX_TEXT);
  }

  function implicitRole(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'button') return 'button';
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'img') return 'img';
    if (tag === 'input') {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      return 'textbox';
    }
    return '';
  }

  function sanitizedSnippet(el) {
    try {
      var clone = el.cloneNode(false);
      for (var index = 0; index < el.attributes.length; index += 1) {
        var attr = el.attributes[index];
        var name = String(attr.name || '').toLowerCase();
        if (!(safeAttrs[name] || name.indexOf('aria-') === 0)) continue;
        if (secretPattern.test(name) || secretPattern.test(attr.value || '')) continue;
        clone.setAttribute(attr.name, String(attr.value || '').slice(0, 300));
      }
      return cleanupText(clone.outerHTML, MAX_HTML);
    } catch (error) {
      return '';
    }
  }

  function computedStylesFor(el) {
    var result = [];
    var computed;
    try {
      computed = window.getComputedStyle(el);
    } catch (error) {
      return result;
    }
    var properties = [
      ['display', 'display'], ['position', 'position'], ['width', 'width'], ['height', 'height'],
      ['margin', 'margin'], ['padding', 'padding'], ['color', 'color'],
      ['backgroundColor', 'background'], ['border', 'border'], ['borderRadius', 'border-radius'],
      ['fontFamily', 'font-family'], ['fontSize', 'font-size'], ['fontWeight', 'font-weight'],
      ['lineHeight', 'line-height'], ['textAlign', 'text-align'], ['zIndex', 'z-index']
    ];
    for (var index = 0; index < properties.length; index += 1) {
      var entry = properties[index];
      var value = cleanupText(computed[entry[0]] || '', 160);
      if (!value || value === 'auto' || value === 'normal') continue;
      if (entry[1] === 'position' && value === 'static') continue;
      if (entry[1] === 'display' && value === 'inline') continue;
      if (entry[1] === 'background' && value === 'rgba(0, 0, 0, 0)') continue;
      result.push({ name: entry[1], value: value });
    }
    return result;
  }

  function nearbyTextFor(el) {
    var result = [];
    var parent = el.parentElement;
    if (!parent) return result;
    var children = parent.children;
    var position = -1;
    for (var index = 0; index < children.length; index += 1) {
      if (children[index] === el) { position = index; break; }
    }
    if (position < 0) return result;
    for (var offset = 1; offset < children.length && result.length < MAX_NEARBY; offset += 1) {
      for (var side = 0; side < 2; side += 1) {
        var sibling = children[side === 0 ? position + offset : position - offset];
        if (!sibling) continue;
        var text = cleanupText(
          typeof sibling.innerText === 'string' ? sibling.innerText : sibling.textContent,
          MAX_TEXT
        );
        if (text) result.push(text);
        if (result.length >= MAX_NEARBY) break;
      }
    }
    return result;
  }

  function ancestorsFor(el) {
    var result = [];
    var current = el.parentElement;
    while (current && result.length < MAX_ANCESTORS) {
      if (current !== overlayHost && current.tagName) result.push(describeNode(current));
      if (current === document.body) break;
      current = current.parentElement;
    }
    return result;
  }

  function extractPayload(el) {
    var rect = el.getBoundingClientRect();
    var computedPosition = '';
    try {
      computedPosition = window.getComputedStyle(el).position;
    } catch (error) {
      computedPosition = '';
    }
    return {
      page: {
        url: location.pathname,
        title: cleanupText(document.title, 200),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        scrollX: window.scrollX,
        scrollY: window.scrollY
      },
      target: {
        selector: buildSelector(el),
        tagName: el.tagName.toLowerCase(),
        role: cleanupText(el.getAttribute('role') || implicitRole(el), 80),
        accessibleName: getAccessibleName(el),
        textSnippet: textFor(el),
        htmlSnippet: sanitizedSnippet(el),
        cssClasses: cleanupText(
          typeof el.className === 'string' ? el.className : el.getAttribute('class') || '',
          500
        ),
        computedStyles: computedStylesFor(el),
        rectViewport: rectPayload(rect),
        rectPage: {
          x: round(rect.x + window.scrollX),
          y: round(rect.y + window.scrollY),
          width: round(Math.max(0, rect.width)),
          height: round(Math.max(0, rect.height))
        },
        isFixed: computedPosition === 'fixed'
      },
      ancestors: ancestorsFor(el),
      nearbyText: nearbyTextFor(el)
    };
  }

  function setPickActive(active) {
    pickActive = Boolean(active);
    if (pickActive) {
      savedCursor = document.documentElement.style.cursor;
      document.documentElement.style.cursor = 'crosshair';
    } else {
      document.documentElement.style.cursor = savedCursor;
      hoverElement = null;
      hideBox(highlightBox);
      hideBox(highlightLabel);
    }
  }

  function onPointerMove(event) {
    if (!pickActive) return;
    var el = resolveElement(event);
    if (!el) {
      hoverElement = null;
      hideBox(highlightBox);
      hideBox(highlightLabel);
      return;
    }
    var rect = el.getBoundingClientRect();
    if (el !== hoverElement) {
      hoverElement = el;
      highlightLabel.textContent = labelFor(el);
    }
    showBox(highlightBox, rect);
    highlightLabel.style.display = 'block';
    highlightLabel.style.left = Math.round(clamp(rect.left, 4, Math.max(4, window.innerWidth - 120))) + 'px';
    highlightLabel.style.top = Math.round(rect.top >= 24 ? rect.top - 21 : rect.bottom + 4) + 'px';
  }

  function onClick(event) {
    if (!pickActive) return;
    var el = resolveElement(event);
    if (!el) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    setPickActive(false);
    selectedElement = el;
    lastSelectedRect = '';
    if (selectionBox) showBox(selectionBox, el.getBoundingClientRect());
    send({ type: 'picked', payload: extractPayload(el) });
    scheduleOverlayUpdate();
  }

  function onKeyDown(event) {
    if (!pickActive || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setPickActive(false);
    send({ type: 'pick-cancelled' });
  }

  function clearSelection() {
    selectedElement = null;
    lastSelectedRect = '';
    hideBox(selectionBox);
  }

  function parseSelector(selector) {
    if (typeof selector !== 'string' || !selector || selector.length > MAX_SELECTOR) return null;
    try {
      return document.querySelector(selector);
    } catch (error) {
      return null;
    }
  }

  function clearMarkers() {
    markers = [];
    if (!markersLayer) return;
    while (markersLayer.firstChild) markersLayer.removeChild(markersLayer.firstChild);
  }

  function syncAnnotations(annotations) {
    ensureOverlay();
    clearMarkers();
    if (!Array.isArray(annotations)) return;
    var count = Math.min(annotations.length, MAX_MARKERS);
    for (var index = 0; index < count; index += 1) {
      var item = annotations[index];
      if (!item || typeof item !== 'object') continue;
      var element = parseSelector(item.selector);
      if (!element) continue;
      var label = item.index > 0 ? String(item.index) : String(index + 1);
      var node = document.createElement('div');
      node.className = 'icode-marker';
      node.textContent = label.slice(0, 4);
      markersLayer.appendChild(node);
      markers.push({ element: element, node: node });
    }
    updateMarkers();
  }

  function updateMarkers() {
    for (var index = 0; index < markers.length; index += 1) {
      var marker = markers[index];
      if (!marker.element || !marker.element.isConnected) {
        marker.node.style.display = 'none';
        continue;
      }
      var rect = marker.element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        marker.node.style.display = 'none';
        continue;
      }
      marker.node.style.display = 'flex';
      marker.node.style.left = Math.round(clamp(rect.right, 8, Math.max(8, window.innerWidth - 8))) + 'px';
      marker.node.style.top = Math.round(clamp(rect.top, 8, Math.max(8, window.innerHeight - 8))) + 'px';
    }
  }

  function flashSelector(selector) {
    ensureOverlay();
    var element = parseSelector(selector);
    if (!element) return;
    flashElement = element;
    flashStarted = performance.now();
    if (flashFrame) cancelAnimationFrame(flashFrame);
    try {
      element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    } catch (error) {
      element.scrollIntoView();
    }
    showBox(flashBox, element.getBoundingClientRect());
    flashFrame = requestAnimationFrame(trackFlash);
  }

  function trackFlash() {
    flashFrame = 0;
    if (!flashElement) {
      hideBox(flashBox);
      return;
    }
    if (!flashElement.isConnected || performance.now() - flashStarted > 1100) {
      flashElement = null;
      hideBox(flashBox);
      return;
    }
    showBox(flashBox, flashElement.getBoundingClientRect());
    flashFrame = requestAnimationFrame(trackFlash);
  }

  function scheduleOverlayUpdate() {
    if (selectedFrame) return;
    selectedFrame = requestAnimationFrame(updateSelectedAndMarkers);
  }

  function updateSelectedAndMarkers() {
    selectedFrame = 0;
    if (selectedElement) {
      if (!selectedElement.isConnected) {
        send({ type: 'selected-rect', rect: null, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight });
        clearSelection();
      } else {
        var rect = selectedElement.getBoundingClientRect();
        showBox(selectionBox, rect);
        var payload = rectPayload(rect);
        var key = payload.x + ',' + payload.y + ',' + payload.width + ',' + payload.height;
        if (key !== lastSelectedRect) {
          lastSelectedRect = key;
          send({
            type: 'selected-rect',
            rect: payload,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight
          });
        }
      }
    }
    updateMarkers();
  }

  function sendReady() {
    ensureOverlay();
    send({
      type: 'ready',
      url: location.pathname,
      title: cleanupText(document.title, 200),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    });
  }

  function handleHostMessage(data) {
    if (!data || data.source !== HOST_SOURCE || typeof data.type !== 'string') return;
    if (data.type === 'ping') sendReady();
    else if (data.type === 'pick') setPickActive(data.active === true);
    else if (data.type === 'sync') syncAnnotations(data.annotations);
    else if (data.type === 'highlight') flashSelector(data.selector);
    else if (data.type === 'clear-selection') clearSelection();
  }

  function install() {
    ensureOverlay();
    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', scheduleOverlayUpdate, true);
    window.addEventListener('resize', scheduleOverlayUpdate, true);
    if (nativeTransport && typeof nativeTransport.subscribe === 'function') {
      nativeTransport.subscribe(handleHostMessage);
    } else {
      window.addEventListener('message', function (event) {
        if (event.source !== window.parent) return;
        handleHostMessage(event.data);
      });
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', sendReady, { once: true });
    } else {
      sendReady();
    }
  }

  install();
})();
