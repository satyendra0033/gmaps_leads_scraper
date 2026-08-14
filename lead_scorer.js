/**
 * Calculates a lead score from 0 to 100 based on marketing opportunity.
 * 
 * Criteria:
 * - Google Profile Opportunity:
 *   - Rating below 4.0: +15 pts (rating < 3.5: +20 pts more, rating < 3.0: +10 pts more)
 *   - Low number of reviews (<= 5: +15 pts, 6-15: +8 pts)
 * - Website Opportunity:
 *   - No website: +35 pts
 *   - Has website but:
 *     - No SSL: +15 pts
 *     - Poor mobile responsiveness (no viewport tag): +15 pts
 *     - No contact/booking form: +10 pts
 *     - Weak SEO (missing title/description/h1): +10 pts
 *     - Outdated website (copyright year < 2025): +10 pts
 *     - No social media presence: +10 pts
 * 
 * Returns { score: number, reason: string }
 */
export function calculateLeadScore(business) {
  let score = 0;
  const reasons = [];

  // 1. Google Rating Opportunity
  const rating = parseFloat(business.rating);
  if (!isNaN(rating)) {
    if (rating < 3.0) {
      score += 45;
      reasons.push(`Very low rating (${rating})`);
    } else if (rating < 3.5) {
      score += 35;
      reasons.push(`Low rating (${rating})`);
    } else if (rating < 4.0) {
      score += 15;
      reasons.push(`Suboptimal rating (${rating})`);
    }
  } else {
    // If no rating is present, it's an opportunity
    score += 10;
    reasons.push("No Google rating");
  }

  // 2. Google Reviews Count Opportunity
  const reviewCount = parseInt(business.reviewCount);
  if (!isNaN(reviewCount)) {
    if (reviewCount < 10) {
      score += 20;
      reasons.push(`Very low review count (${reviewCount} reviews)`);
    } else if (reviewCount < 30) {
      score += 12;
      reasons.push(`Low review count (${reviewCount} reviews)`);
    } else if (reviewCount < 50) {
      score += 6;
      reasons.push(`Suboptimal review count (${reviewCount} reviews)`);
    }
  } else {
    score += 20;
    reasons.push("No reviews");
  }

  // 3. Website & Digital Presence Opportunity
  if (!business.website) {
    score += 35;
    reasons.push("No website");
  } else {
    let websiteScore = 0;

    // SSL check
    if (business.sslStatus === "missing") {
      websiteScore += 15;
      reasons.push("No SSL certificate");
    }

    // Mobile responsiveness
    if (business.mobileResponsive === "no") {
      websiteScore += 15;
      reasons.push("Poor mobile responsiveness");
    }

    // Contact/Booking form
    if (business.hasContactForm === "no") {
      websiteScore += 10;
      reasons.push("No contact/booking form");
    }

    // Weak SEO
    if (business.weakSEO === "yes") {
      websiteScore += 10;
      reasons.push("Weak website SEO");
    }

    // Outdated design (copyright year check)
    if (business.outdatedWebsite === "yes") {
      websiteScore += 10;
      reasons.push("Outdated website copyright");
    }

    // No social media
    if (business.hasSocialMedia === "no") {
      websiteScore += 10;
      reasons.push("No social media presence");
    }

    // Limit website-related opportunities to a maximum of 55 points so
    // we don't skew the score too much over businesses with no website at all.
    score += Math.min(55, websiteScore);
  }

  // Cap the final score at 100 and floor at 0
  const finalScore = Math.max(0, Math.min(100, score));
  const reasonStr = reasons.length > 0 ? reasons.join("; ") : "Good online presence";

  return {
    score: finalScore,
    reason: reasonStr
  };
}
