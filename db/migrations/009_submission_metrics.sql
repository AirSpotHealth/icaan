ALTER TABLE app.submissions
 ADD COLUMN temperature double precision CHECK(temperature BETWEEN -80 AND 100),
 ADD COLUMN humidity double precision CHECK(humidity BETWEEN 0 AND 100),
 ADD COLUMN pm25 double precision CHECK(pm25 BETWEEN 0 AND 10000);
