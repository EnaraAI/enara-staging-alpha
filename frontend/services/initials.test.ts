import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameInitials } from './initials.ts';

test('avatar initials: first and family name; Arabic letters apart and without the article; one name, one letter', () => {
  assert.equal(nameInitials('راكان عبدالله محمد السبيعي'), 'ر س');
  assert.equal(nameInitials('نورة العتيبي'), 'ن ع');
  assert.equal(nameInitials('زياد خالد عبدالعزيز العمري'), 'ز ع');
  assert.equal(nameInitials('سارة'), 'س');
  assert.equal(nameInitials('عبد الله آل سعود'), 'ع س');
  assert.equal(nameInitials('Reem Al Harbi'), 'RH');
  assert.equal(nameInitials('mohamed'), 'M');
  assert.equal(nameInitials('  '), '?');
  assert.equal(nameInitials(undefined), '?');
});
