import { safeUrl } from './model.js';

export const $ = id => document.getElementById(id);
export function node(tag, className = '', text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = String(text);
  return result;
}
export function categoryIcon(category) {
  return `./assets/categories/${category?.icon || 'info.svg'}`;
}
export function renderCategories(categories, places, selected, onChange) {
  const groups = new Map();
  const counts = new Map();
  places.forEach(place => counts.set(place.categoryId, (counts.get(place.categoryId) || 0) + 1));
  const fragment = document.createDocumentFragment();
  categories.forEach(category => {
    if (!groups.has(category.group)) {
      const details = node('details', 'category-group');
      details.open = true;
      details.append(node('summary', '', category.group));
      groups.set(category.group, details);
      fragment.append(details);
    }
    const label = node('label', 'category-label');
    const checkbox = node('input');
    checkbox.type = 'checkbox';
    checkbox.value = category.id;
    checkbox.checked = selected.has(category.id);
    checkbox.addEventListener('change', () => onChange(category.id, checkbox.checked));
    const image = node('img');
    image.src = categoryIcon(category);
    image.alt = '';
    label.append(checkbox, image, node('span', '', category.label),
      node('small', '', category.id === 'nationparks' ? 'подложка' : counts.get(category.id) || 0));
    groups.get(category.group).append(label);
  });
  $('category-groups').replaceChildren(fragment);
}
export function updateCategoryChecks(selected) {
  $('category-groups').querySelectorAll('input').forEach(input => {
    input.checked = selected.has(input.value);
  });
}
export function renderList(places, categories, favoriteIds, selectedId, onSelect, emptyText) {
  const fragment = document.createDocumentFragment();
  const lookup = new Map(categories.map(category => [category.id, category]));
  if (!places.length) {
    const empty = node('div', 'empty-state');
    empty.append(node('strong', '', 'Пока ничего не найдено'), node('span', '', emptyText));
    fragment.append(empty);
  }
  places.forEach(place => {
    const category = lookup.get(place.categoryId);
    const button = node('button', `place-item${place.id === selectedId ? ' selected' : ''}`);
    button.type = 'button';
    button.dataset.placeId = place.id;
    button.setAttribute('aria-pressed', String(place.id === selectedId));
    const icon = node('img', 'place-item-icon');
    icon.src = categoryIcon(category);
    icon.alt = '';
    const body = node('span', 'place-item-text');
    body.append(node('span', 'place-item-title', place.title),
      node('span', 'place-item-category', category?.label || 'Место'));
    if (place.address) body.append(node('span', 'place-item-meta', place.address));
    else if (Number.isFinite(place.rating)) body.append(node('span', 'place-item-meta', `Рейтинг в исходных данных: ${place.rating.toFixed(1)}`));
    const saved = favoriteIds.has(place.id);
    button.append(icon, body, node('span', saved ? 'place-item-saved' : 'place-item-arrow', saved ? '♥' : '›'));
    button.addEventListener('click', () => onSelect(place.id));
    fragment.append(button);
  });
  $('place-list').replaceChildren(fragment);
  $('results-count').textContent = `${places.length} ${plural(places.length, ['место', 'места', 'мест'])}`;
}
export function plural(count, forms) {
  const mod = count % 100;
  return forms[mod >= 11 && mod <= 14 ? 2 : count % 10 === 1 ? 0 : count % 10 >= 2 && count % 10 <= 4 ? 1 : 2];
}
function externalLink(url, label) {
  const href = safeUrl(url);
  if (!href) return null;
  const link = node('a', 'button button-quiet', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}
export function renderCard(place, category, isFavorite) {
  $('sheet-title').textContent = place.title;
  $('sheet-category').textContent = category?.label || 'Место';
  $('sheet-subtitle').textContent = place.address || 'Набережные Челны и окрестности';
  $('sheet-icon').src = categoryIcon(category);
  $('sheet-favorite').textContent = isFavorite ? 'В избранном ♥' : 'В избранное';
  $('sheet-favorite').setAttribute('aria-pressed', String(isFavorite));
  const fragment = document.createDocumentFragment();
  const imageUrl = (place.images || []).map(safeUrl).find(Boolean);
  if (imageUrl) {
    const image = node('img', 'place-photo');
    image.src = imageUrl;
    image.alt = place.title;
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => {
      image.replaceWith(node('p', 'muted', 'Фото сейчас недоступно. Внешние фотографии требуют сети.'));
    }, { once: true });
    fragment.append(image);
  }
  if (place.description) fragment.append(node('h3', '', 'О месте'), node('p', '', place.description));
  else fragment.append(node('p', 'muted', 'В исходном наборе пока нет описания этого места.'));
  const details = node('dl', 'card-details');
  const addDetail = (title, value) => {
    details.append(node('dt', '', title), node('dd', '', value));
  };
  if (place.address) addDetail('АДРЕС', place.address);
  if (Number.isFinite(place.rating)) addDetail('РЕЙТИНГ В ИСХОДНЫХ ДАННЫХ', place.rating.toFixed(1));
  if (place.phone) addDetail('ТЕЛЕФОН', place.phone);
  if (details.childNodes.length) fragment.append(details);
  const actions = node('div', 'card-actions');
  const website = externalLink(place.website, 'Сайт места ↗');
  if (website) actions.append(website);
  if (place.phone) {
    const digits = String(place.phone).replace(/[^+\d]/g, '').replace(/(?!^)\+/g, '');
    if (/^\+?\d{7,15}$/.test(digits)) {
      const phone = node('a', 'button button-quiet', 'Позвонить');
      phone.href = `tel:${digits}`;
      actions.append(phone);
    }
  }
  if (Array.isArray(place.anchor)) {
    const maps = externalLink(`https://yandex.ru/maps/?pt=${place.anchor[0]},${place.anchor[1]}&z=16&l=map`, 'Открыть в картах ↗');
    if (maps) actions.append(maps);
  }
  if (actions.childNodes.length) fragment.append(actions);
  fragment.append(node('p', 'card-source', 'Данные из исходного проекта «Айда». Сведения об организациях могут измениться. Проверьте время работы перед посещением. Избранное хранится только на этом устройстве.'));
  $('sheet-content').replaceChildren(fragment);
  $('sheet-content').scrollTop = 0;
}
