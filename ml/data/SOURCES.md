# Data sources

## Bengali Colloquial Dataset of Primary Medical Issues for Improving Health System

- Authors: M. F. Mridha, Tanvir Islam, Sakila Mahbin Zinat (Bangladesh University of Business and Technology)
- Version 3, published 9 July 2021, Mendeley Data. DOI: [10.17632/4tt953xwk2.3](https://doi.org/10.17632/4tt953xwk2.3)
- License: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- Raw files: `raw/bubt_colloquial/` (`specialist_all.csv`, `train.csv`, `test.csv`, `ner_tokens.csv`), unchanged.
- The authors say the data is for health-system and NLP research and must not be used for treatment.

### Changes we made (`ml/scripts/prepare_bubt.py` → `processed/`)

- Text: Unicode NFC, collapsed whitespace, added missing spaces (for example "আমারহঠাৎ" → "আমার হঠাৎ").
- Mapped the dataset's specialist labels to the app's specialty keys. ENT, Dentist, Ophthalmologist and Surgery have no doctor in the app and are marked `outside_app`.
- Added our own draft fields: red-flag candidates, child-patient flag, duplicate and label-conflict markers, doubtful-label notes. **These are not from the authors and have not been checked by a doctor.**
- Built a term list (`lexicon.csv`) from the NER tags, keeping each token's most common tag.

## A Structured Bangla Dataset of Disease-Symptom Associations to Improve Diagnostic Accuracy

- Authors: Abdullah Al Shafi Ratul, Rowzatul Zannat, Abdul Muntakim (Khulna University of Engineering and Technology)
- Version 5, published 30 May 2025, Mendeley Data. DOI: [10.17632/rjgjh8hgrt.5](https://doi.org/10.17632/rjgjh8hgrt.5)
- License: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- Related paper: "Bridging the Gap in Bangla Healthcare: Machine Learning Based Disease Prediction Using a Symptoms-Disease Dataset", IEEE ECCE 2025, doi 10.1109/ECCE64574.2025.11012950
- The original is a 0/1 matrix: 85 diseases, 172 symptoms, 758 rows. Our copy has 756 rows; row 742 is one of the missing ones.
- Raw files: `raw/kuet_disease_symptom/` (`disease_symptoms_long.csv`, `symptom_glossary.csv`, `disease_department_map.csv`, `disease_profiles.json`), unchanged. These are not the original matrix: someone had already converted it to these 4 files before they were added here. The `department` and `urgent` columns did not come from the dataset's authors.

### Changes we made (`ml/scripts/prepare_kuet.py` → `processed/conditions.json`, `symptom_terms.csv`, `kuet_review.csv`, `kuet_summary.md`)

- Each row is one disease's symptom list with a few symptoms left out, so the files are a symptom checklist per disease, not patient records. We use them only as a list of possible conditions and the department to see, not to train a classifier.
- Merged same-meaning terms and the two spellings of র‍্যাশ. Added English for 97 blank terms and corrected 3 translations.
- Marked 4 diseases as not for use in Bangladesh, and 12 symptom lists for a doctor to check. Mapped departments to the app's specialty keys.
- **None of this has been checked by a doctor.**

## Guideline rule files (`ml/guidelines/`)

Hand-written summaries of clinical guidelines, turned into red-flag rules in `backend/app/redflags.py` and
checked by `backend/tests/test_guidelines.py` (each file's `test_cases`). They are for triage only, not
treatment, and have not been checked by a doctor.

- `dengue_rules.json`: DGHS Bangladesh, *National Guideline for Clinical Management of Dengue Syndrome* (4th edition 2018, revised draft 2020). The page numbers in the file have not been checked against the PDF yet.
- `pregnancy_rules.json`: WHO, *Counselling for Maternal and Newborn Health Care: A Handbook for Building Skills* (2013), and CDC *Hear Her* urgent maternal warning signs.
- `child_rules.json`: DGHS Bangladesh IMCI job aide (2 months-5 years, and young infants 0-2 months), based on the WHO/UNICEF IMCI protocol.

Where the app differs from a file:
- Fever with "red spots on the skin" (dengue p.32) is urgent, not an emergency: patients call any dengue rash "লাল দাগ". The AI asks whether the spots fade when pressed, and a rash that does not fade is an emergency.
- "Giddiness" (dengue p.27) only counts as dizziness on standing up, with fever.
- In a child, fast breathing alone is urgent (IMCI: pneumonia, see a doctor today), not an emergency.
