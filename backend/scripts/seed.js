require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const DEV_PASSWORD = 'Dev12345'; // fake, local dev only
// Campus: Gulistan-e-Jauhar Block 18, Karachi (approximate point; check it on a map).
const CAMPUS = { lat: 24.9056, lng: 67.1383 };
const pad = (n) => String(n).padStart(4, '0');

// Staff: phone +9230000000NN in this order. Homes are fake points spread over Karachi.
// Demo cases: Bilal is on leave tomorrow and his licence ends in 40 days, Salman drives
// drop-offs only, Tariq's licence has expired, Danish's documents wait for the head.
// The others are enough for every shift of a normal day (a van does one pickup shift
// and one drop-off shift a day).
const staff = [
  { name: 'Hamid Head', roles: ['head', 'captain'], plate: 'FAKE-001', own: 'captain_owned', status: 'verified', expiryDays: 300, home: [24.915, 67.125] }, // Gulistan-e-Jauhar
  { name: 'Imran Captain', roles: ['captain'], plate: 'FAKE-002', own: 'captain_owned', status: 'verified', expiryDays: 200, home: [24.925, 67.09] }, // Gulshan-e-Iqbal
  { name: 'Bilal Captain', roles: ['captain'], plate: 'FAKE-003', own: 'head_provided', status: 'verified', expiryDays: 40, home: [24.88, 67.065] }, // Bahadurabad
  { name: 'Salman PartTime', roles: ['captain'], plate: 'FAKE-004', own: 'captain_owned', status: 'verified', expiryDays: 150, unavailable: ['A', 'B', 'C', 'D'], home: [24.935, 67.045] }, // North Nazimabad
  { name: 'Tariq Expired', roles: ['captain'], plate: 'FAKE-005', own: 'head_provided', status: 'verified', expiryDays: -10, home: [24.87, 67.15] }, // Shah Faisal
  { name: 'Danish Pending', roles: ['captain'], plate: 'FAKE-006', own: 'captain_owned', status: 'pending', expiryDays: 100, home: [24.95, 67.15] }, // Safoora
  { name: 'Kashif Captain', roles: ['captain'], plate: 'FAKE-007', own: 'captain_owned', status: 'verified', expiryDays: 250, home: [24.82, 67.035] }, // Clifton
  { name: 'Nadeem Captain', roles: ['captain'], plate: 'FAKE-008', own: 'head_provided', status: 'verified', expiryDays: 250, home: [24.805, 67.06] }, // DHA
  { name: 'Rashid Captain', roles: ['captain'], plate: 'FAKE-009', own: 'captain_owned', status: 'verified', expiryDays: 250, home: [24.915, 67.035] }, // Nazimabad
  { name: 'Usman Captain', roles: ['captain'], plate: 'FAKE-010', own: 'head_provided', status: 'verified', expiryDays: 250, home: [24.93, 67.075] }, // FB Area
  { name: 'Waqas Captain', roles: ['captain'], plate: 'FAKE-011', own: 'captain_owned', status: 'verified', expiryDays: 250, home: [24.945, 67.13] }, // Scheme 33
  { name: 'Junaid Captain', roles: ['captain'], plate: 'FAKE-012', own: 'captain_owned', status: 'verified', expiryDays: 220, home: [24.9, 67.1] }, // Gulshan Block 10
  { name: 'Faisal Captain', roles: ['captain'], plate: 'FAKE-013', own: 'head_provided', status: 'verified', expiryDays: 220, home: [24.87, 67.06] }, // PECHS
  { name: 'Asif Captain', roles: ['captain'], plate: 'FAKE-014', own: 'captain_owned', status: 'verified', expiryDays: 220, home: [24.94, 67.05] }, // North Nazimabad
  { name: 'Zubair Captain', roles: ['captain'], plate: 'FAKE-015', own: 'head_provided', status: 'verified', expiryDays: 220, home: [24.81, 67.045] }, // DHA Phase 5
  { name: 'Kamran Captain', roles: ['captain'], plate: 'FAKE-016', own: 'captain_owned', status: 'verified', expiryDays: 220, home: [24.95, 67.2] }, // Malir
  { name: 'Shahid Captain', roles: ['captain'], plate: 'FAKE-017', own: 'head_provided', status: 'verified', expiryDays: 220, home: [25.0, 67.12] }, // Gulshan-e-Maymar
];

// Students: phone +9231100000NN in this order. Fake names and homes around Karachi.
// [name, lat, lng, note for the captain, pickup shift, drop-off shift, pickup on Tue/Thu or null]
// Shifts: A 08:00, B 10:00, C 11:00, D 14:00 (Tue/Thu) pickups; Y 15:30, Z 18:30 drop-offs.
const students = [
  // Close to campus: Gulistan-e-Jauhar, Safoora, Scheme 33
  ['Ayesha Siddiqui', 24.9128, 67.1269, 'Gulistan-e-Jauhar Block 13, house opposite the park', 'A', 'Y', null],
  ['Hamza Qureshi', 24.919, 67.1335, 'Gulistan-e-Jauhar Block 15, Rufi Lake Drive, Tower B gate', 'A', 'Y', null],
  ['Mahnoor Khan', 24.9093, 67.1186, 'Gulistan-e-Jauhar Block 7, near Johar Chowrangi', 'A', 'Y', null],
  ['Usman Farooq', 24.9426, 67.154, 'Safoora Goth, near Safoora Chowrangi, green gate', 'A', 'Z', null],
  ['Zainab Raza', 24.9467, 67.1263, 'Gulzar-e-Hijri, Scheme 33, lane behind the mosque', 'B', 'Z', null],
  ['Ali Hassan', 24.955, 67.159, 'Saadi Town Block 4, corner house', 'A', 'Y', null],
  // Gulshan-e-Iqbal
  ['Fatima Sheikh', 24.9216, 67.0937, 'Gulshan Block 13-D, near the Urdu University gate', 'A', 'Y', null],
  ['Bilal Ahmed', 24.9205, 67.0835, 'Gulshan Block 5, near Aziz Bhatti Park', 'A', 'Y', null],
  ['Sana Malik', 24.9076, 67.1003, 'Gulshan Block 10-A, white building, 3rd floor', 'A', 'Z', 'D'],
  ['Omar Baig', 24.9265, 67.0965, 'Gulshan Block 2, near Disco Bakery', 'B', 'Z', null],
  ['Hira Javed', 24.893, 67.102, 'Askari IV, Rashid Minhas Road, gate 2', 'A', 'Y', null],
  // Bahadurabad, PECHS, Tariq Road
  ['Saad Mirza', 24.8828, 67.067, 'Bahadurabad, near Char Minar Chowrangi', 'A', 'Y', null],
  ['Areeba Hashmi', 24.8805, 67.0695, 'Bahadurabad Block 3, behind the bank', 'A', 'Y', null],
  ['Taha Rizvi', 24.8689, 67.0615, 'PECHS Block 2, near Khalid bin Waleed Road', 'B', 'Z', null],
  ['Maryam Aslam', 24.8735, 67.061, 'PECHS Block 6, off Tariq Road', 'A', 'Z', null],
  // Nazimabad, North Nazimabad, FB Area
  ['Daniyal Shah', 24.9134, 67.0306, 'Nazimabad No. 3, near Abbasi Shaheed Hospital', 'A', 'Y', null],
  ['Iqra Naveed', 24.9442, 67.0466, 'North Nazimabad Block H, near Hyderi Market', 'A', 'Y', null],
  ['Hassan Abbasi', 24.9318, 67.0395, 'North Nazimabad Block L, yellow gate', 'B', 'Z', null],
  ['Rimsha Tariq', 24.9311, 67.0727, 'FB Area Block 13, near Ayesha Manzil', 'A', 'Y', null],
  ['Faizan Ali', 24.918, 67.04, 'Nazimabad No. 7, opposite the school', 'C', 'Z', null],
  // Clifton
  ['Aliza Hussain', 24.817, 67.0278, 'Clifton Block 5, near Teen Talwar', 'A', 'Y', null],
  ['Shayan Kazmi', 24.827, 67.031, 'Clifton Block 2, apartment above the pharmacy', 'A', 'Y', null],
  ['Noor Fatima', 24.821, 67.034, 'Clifton Block 4, near Boat Basin', 'B', 'Z', null],
  // DHA
  ['Rayyan Chaudhry', 24.804, 67.042, 'DHA Phase 5, Khayaban-e-Shahbaz', 'A', 'Y', null],
  ['Emaan Saeed', 24.8, 67.057, 'DHA Phase 6, Khayaban-e-Bukhari, lane 4', 'A', 'Y', null],
  ['Zaid Anwar', 24.821, 67.075, 'DHA Phase 7, near Khayaban-e-Ittehad', 'C', 'Z', null],
  ['Laiba Usmani', 24.785, 67.08, 'DHA Phase 8, near Zulfiqar Commercial', 'A', 'Z', null],
  // Further out, to test long trips
  ['Ahmed Raza', 24.878, 67.155, 'Shah Faisal Colony No. 2, near the railway crossing', 'A', 'Y', null],
  ['Anaya Jamil', 25.011, 67.12, 'Gulshan-e-Maymar Sector X, near the main gate', 'B', 'Z', null],
  ['Musa Khalid', 24.951, 67.208, 'Malir Cantt, near Tank Chowk', 'A', 'Y', 'D'],
];
// The last test account: first login (must change the password and set a home location).
const NEW_STUDENT = { name: 'New Student', pickup: 'A', dropoff: 'Y' };

async function addUser(conn, u) {
  const [r] = await conn.query(
    `INSERT INTO users (full_name, phone, password_hash, must_change_password, home_lat, home_lng, address_note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [u.name, u.phone, u.hash, u.mustChange, u.lat, u.lng, u.note || null]
  );
  return r.insertId;
}

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });

  try {
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM users');
    if (n > 0) {
      console.log('Users already exist, nothing done. Use "npm run db:fresh" to rebuild from scratch.');
      return;
    }

    const hash = await bcrypt.hash(DEV_PASSWORD, 10);
    await conn.beginTransaction();

    let headId = null;
    for (let i = 0; i < staff.length; i++) {
      const s = staff[i];
      const [lat, lng] = s.home;
      const id = await addUser(conn, { name: s.name, phone: `+92300000${pad(i + 1)}`, hash, lat, lng, mustChange: false });
      if (i === 0) headId = id;

      for (const role of s.roles) {
        await conn.query('INSERT INTO user_roles (user_id, role) VALUES (?, ?)', [id, role]);
      }

      const verified = s.status === 'verified';
      await conn.query(
        `INSERT INTO captain_documents
           (captain_id, cnic_encrypted, licence_no_encrypted, licence_expiry, verification_status, verified_by, verified_at)
         VALUES (?, ?, ?, DATE_ADD(CURDATE(), INTERVAL ? DAY), ?, ?, ?)`,
        [id, `FAKE-CNIC-${i + 1}`, `FAKE-LIC-${i + 1}`, s.expiryDays, s.status, verified ? headId : null, verified ? new Date() : null]
      );

      await conn.query(
        'INSERT INTO vans (plate_number, capacity, ownership, captain_id) VALUES (?, 7, ?, ?)',
        [s.plate, s.own, id]
      );

      for (const shift of s.unavailable || []) {
        await conn.query('INSERT INTO captain_unavailable_shifts (captain_id, shift_code) VALUES (?, ?)', [id, shift]);
      }

      if (s.name.startsWith('Bilal')) {
        await conn.query(
          `INSERT INTO captain_leaves (captain_id, leave_date, shift_code, reason, created_by)
           VALUES (?, DATE_ADD(CURDATE(), INTERVAL 1 DAY), NULL, 'Fake: family event', ?)`,
          [id, headId]
        );
      }
    }

    const [term] = await conn.query(
      "INSERT INTO terms (name, start_date, end_date) VALUES ('Fall 2026', '2026-09-01', '2026-12-31')"
    );

    const addStudent = async (i, u, days) => {
      const id = await addUser(conn, { ...u, phone: `+92311000${pad(i)}`, hash });
      await conn.query('INSERT INTO user_roles (user_id, role) VALUES (?, ?)', [id, 'student']);
      for (let day = 1; day <= 5; day++) {
        const [pickup, dropoff] = days(day);
        await conn.query(
          `INSERT INTO student_schedule (term_id, student_id, weekday, pickup_shift_code, dropoff_shift_code, updated_by)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [term.insertId, id, day, pickup, dropoff, headId]
        );
      }
    };
    for (const [i, [name, lat, lng, note, pickup, dropoff, tueThu]] of students.entries()) {
      await addStudent(i + 1, { name, lat, lng, note, mustChange: false }, (day) => [
        tueThu && (day === 2 || day === 4) ? tueThu : pickup,
        dropoff,
      ]);
    }
    await addStudent(students.length + 1, { name: NEW_STUDENT.name, lat: null, lng: null, mustChange: true }, () => [
      NEW_STUDENT.pickup,
      NEW_STUDENT.dropoff,
    ]);

    await conn.query(
      `INSERT INTO app_settings (setting_key, setting_value, updated_by) VALUES
         ('campus_lat', ?, ?), ('campus_lng', ?, ?)`,
      [String(CAMPUS.lat), headId, String(CAMPUS.lng), headId]
    );

    await conn.commit();
    console.log(`Seeded (Karachi): ${staff.length} staff with vans, ${students.length + 1} students, 1 term, schedules, 1 leave, campus location.`);
    console.log(`Login with any phone, e.g. +92300000${pad(1)} (head) or +92311000${pad(1)} (student), password: ${DEV_PASSWORD}`);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
