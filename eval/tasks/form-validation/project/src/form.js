import { validate } from './validate.js';

const form = document.querySelector('#signup');
const list = document.querySelector('#errors');

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const errors = validate(Object.fromEntries(new FormData(form)));
  list.replaceChildren(
    ...Object.values(errors).map((message) => {
      const item = document.createElement('li');
      item.textContent = message;
      return item;
    }),
  );
});
