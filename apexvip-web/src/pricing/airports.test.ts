import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airportFor, fixedAirportFor, fixedAirportRate, FIXED_AIRPORT_RADIUS_KM } from './airports.ts';

test('airportFor: the app list and typed airport names', () => {
  for (const t of ['Heathrow T2', 'Heathrow T3', 'Heathrow T4', 'Heathrow T5', 'London Heathrow Airport', 'LHR']) {
    assert.equal(airportFor(t), 'heathrow', t);
  }
  assert.equal(airportFor('Gatwick North'), 'gatwick');
  assert.equal(airportFor('Gatwick South'), 'gatwick');
  assert.equal(airportFor('lgw'), 'gatwick');
  assert.equal(airportFor('Stansted'), 'stansted');
  assert.equal(airportFor('London Stansted Airport'), 'stansted');
  assert.equal(airportFor('Luton'), 'luton');
  assert.equal(airportFor('Luton Airport, Bedfordshire'), 'luton');
  assert.equal(airportFor('City Airport'), 'city');
  assert.equal(airportFor('London City Airport, E16'), 'city');
  assert.equal(airportFor('LCY'), 'city');
});

test('airportFor: ordinary addresses are not airports', () => {
  for (const t of ['Mayfair, London W1', '14 Chester Square', 'Luton town centre', 'Stansted Mountfitchet',
    'Victoria Stn', 'City of London', '', null, undefined, 42]) {
    assert.equal(airportFor(t), null, String(t));
  }
});

const mayfair = { lat: 51.5098, lng: -0.1478 };
const oxford = { lat: 51.752, lng: -1.2577 };
const croydon = { lat: 51.3762, lng: -0.0982 }; // ~15 km from Charing Cross

test('fixedAirportFor: one end an airport, the other in London', () => {
  assert.equal(fixedAirportFor({ from: 'Mayfair', to: 'Heathrow T5', fromAt: mayfair }), 'heathrow');
  assert.equal(fixedAirportFor({ from: 'Gatwick North', to: 'Croydon', toAt: croydon }), 'gatwick'); // arrivals
  assert.equal(fixedAirportFor({ from: 'Mayfair', to: 'City Airport' }), 'city'); // position unknown: fixed
});

test('fixedAirportFor: distance pricing otherwise', () => {
  assert.equal(fixedAirportFor({ from: 'Oxford', to: 'Heathrow T5', fromAt: oxford }), null); // outside 20 miles
  assert.equal(fixedAirportFor({ from: 'Heathrow T5', to: 'Oxford', toAt: oxford }), null);
  assert.equal(fixedAirportFor({ from: 'Heathrow T5', to: 'Gatwick South' }), null); // airport to airport
  assert.equal(fixedAirportFor({ from: 'Mayfair', to: 'Soho' }), null); // no airport
  assert.ok(FIXED_AIRPORT_RADIUS_KM > 30 && FIXED_AIRPORT_RADIUS_KM < 33); // 20 miles
});

test('fixedAirportRate reads the per-airport rate-card keys', () => {
  const card = { heathrow_s: 100, heathrow_v: 145, gatwick_s: 140, city_v: 100 };
  assert.equal(fixedAirportRate(card, 'heathrow', 's'), 100);
  assert.equal(fixedAirportRate(card, 'heathrow', 'v'), 145);
  assert.equal(fixedAirportRate(card, 'gatwick', 's'), 140);
  assert.equal(fixedAirportRate(card, 'city', 'v'), 100);
  assert.equal(fixedAirportRate(card, 'luton', 's'), 0);
});
