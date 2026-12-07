const asyncHandler = require('../utils/asyncHandler');
const users = require('../models/userModel');
const pool = require('../db');
const places = require('../services/places');
const { latestRequest } = require('./profile.controller');
const { today } = require('../utils/time');

// Shape matches "me" / "meCaptain" in docs/mock-data.json. Database snake_case is
// converted to the contract's camelCase here, and nowhere else.
exports.getMe = asyncHandler(async (req, res) => {
  const u = req.user.row;
  const locationSet = u.home_lat !== null && u.home_lng !== null;

  const body = {
    id: u.user_id,
    fullName: u.full_name,
    phone: u.phone,
    email: u.email,
    roles: req.user.roles,
    mustChangePassword: req.user.mustChangePassword,
    locationSet,
    location: locationSet
      ? { lat: u.home_lat, lng: u.home_lng, mapsUrl: u.maps_url, addressNote: u.address_note }
      : null,
  };

  // Moving the home point needs the head's approval: the latest request, or null.
  body.locationRequest = await latestRequest(pool, u.user_id);

  // Students: one-off pickup / drop-off places allowed and used, this month and next.
  if (req.user.roles.includes('student')) {
    body.ridePlaces = await places.quota(pool, u.user_id, today());
  }

  if (req.user.roles.includes('captain')) {
    body.licenceExpiresInDays = await users.getLicenceDaysLeft(u.user_id);
  }
  res.json(body);
});
