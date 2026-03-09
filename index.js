const express = require('express');
const app = express();
const PORT = 3000;

app.get('/', (req, res) => {
  res.send('Attendance Server is running!');
});

app.listen(PORT, () => {
  console.log(`Server is breathing on http://localhost:${PORT}`);
}); 