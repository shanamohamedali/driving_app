import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isInServiceArea } from '@app/shared';

const inside: Record<string, [number, number]> = {
  Thiruvananthapuram: [8.5241, 76.9366],
  Kollam: [8.8932, 76.6141],
  Alappuzha: [9.4981, 76.3388],
  Kottayam: [9.5916, 76.5222],
  'Kochi (Fort Kochi)': [9.9658, 76.2421],
  'Kochi (Kakkanad)': [10.0159, 76.3419],
  'Kochi airport': [10.152, 76.4019],
  Munnar: [10.0889, 77.0595],
  Thrissur: [10.5276, 76.2144],
  Guruvayur: [10.5946, 76.0414],
  Palakkad: [10.7867, 76.6548],
  Malappuram: [11.051, 76.0711],
  Kozhikode: [11.2588, 75.7804],
  Kalpetta: [11.6085, 76.082],
  Kannur: [11.8745, 75.3704],
  Kasaragod: [12.4996, 74.9869],
};

const outside: Record<string, [number, number]> = {
  Bengaluru: [12.9716, 77.5946],
  Mangaluru: [12.9141, 74.856],
  Madikeri: [12.4244, 75.7382],
  Ooty: [11.4102, 76.695],
  Coimbatore: [11.0168, 76.9558],
  Madurai: [9.9252, 78.1198],
  Nagercoil: [8.1833, 77.4119],
  Chennai: [13.0827, 80.2707],
};

test('Kerala towns are inside the service area', () => {
  for (const [name, [lat, lng]] of Object.entries(inside)) assert.ok(isInServiceArea(lat, lng), `${name} should be inside`);
});

test('places outside Kerala are refused', () => {
  for (const [name, [lat, lng]] of Object.entries(outside)) assert.ok(!isInServiceArea(lat, lng), `${name} should be outside`);
});
